import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { LocalSkillContent } from '@lobechat/electron-client-ipc';
import { LOCAL_SKILL_DIRS } from '@lobechat/heterogeneous-agents/localSkillAgents';

/**
 * Where the skills of this computer's user are, relative to the home folder: what agents
 * read, and where `lh` keeps the ones it links into them.
 */
export const SKILL_ROOTS = [
  ...LOCAL_SKILL_DIRS.map((dir) => path.normalize(dir)),
  path.join(process.env.LOBEHUB_CLI_HOME?.trim() || '.lobehub', 'skills'),
];

const SKILL_MD = 'SKILL.md';
const IGNORED = new Set(['.DS_Store', '.git', '.venv', '__pycache__', 'node_modules']);
const MAX_FILES = 500;
/** A longer file is listed without its text. */
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

const isWithin = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

/**
 * One skill folder's files, for reading in the app. Only a direct child of a skill root is
 * opened, so a page can never ask for another part of the disk; links leading out of the
 * folder are left out for the same reason.
 */
export const readLocalSkill = async (dir: string): Promise<LocalSkillContent> => {
  const resolved = path.resolve(dir);
  const roots = SKILL_ROOTS.map((relative) => path.join(homedir(), relative));
  if (!roots.includes(path.dirname(resolved))) throw new Error('Not a skill folder');

  const root = await realpath(resolved);
  const files: LocalSkillContent['files'] = [];
  const hash = createHash('sha256');
  let total = 0;

  const visit = async (folder: string, prefix: string, parents: string[]): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (IGNORED.has(entry.name) || files.length >= MAX_FILES) continue;
      const relativePath = prefix + entry.name;
      const target = await realpath(path.join(folder, entry.name)).catch(() => undefined);
      if (!target || !isWithin(root, target) || parents.includes(target)) continue;

      const info = await stat(target);
      if (info.isDirectory()) {
        await visit(target, `${relativePath}/`, [...parents, target]);
        continue;
      }
      if (!info.isFile()) continue;

      hash.update(`${relativePath}\0${info.size}\0${info.mtimeMs}\0`);
      if (info.size > MAX_FILE_BYTES || total + info.size > MAX_TOTAL_BYTES) {
        files.push({ path: relativePath });
        continue;
      }
      total += info.size;
      const content = await readFile(target);
      files.push({
        // A NUL byte never appears in text.
        ...(!content.includes(0) && { content: content.toString('utf8') }),
        path: relativePath,
      });
    }
  };
  await visit(root, '', [root]);

  return {
    files: files.filter(({ path: name }) => name !== SKILL_MD),
    revision: hash.digest('hex').slice(0, 16),
    skillMd: files.find(({ path: name }) => name === SKILL_MD)?.content ?? '',
  };
};
