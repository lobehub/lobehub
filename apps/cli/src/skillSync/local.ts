import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import { fingerprint, isWithin, readFrontMatter, readSkillFolder, SKILL_MD } from './package';

/**
 * Where agents keep a user's own skills. `.agents/skills` is the shared one
 * (Codex, Cursor, Gemini CLI, …); Claude Code reads only its own.
 */
export const SHARED_SKILLS_DIR = path.join('.agents', 'skills');
export const CLAUDE_SKILLS_DIR = path.join('.claude', 'skills');
const SKILL_DIRS = [SHARED_SKILLS_DIR, CLAUDE_SKILLS_DIR, path.join('.codex', 'skills')];

/** Claude Code downloads the skills of a claude.ai account into this one itself. */
const CLAUDE_SYNCED_DIR = 'synced';

export interface LocalSkill {
  description?: string;
  /** The folder as the agent sees it. */
  dir: string;
  /** Set when the folder is a link to somewhere else, such as a project's repository. */
  linkTarget?: string;
  name: string;
  /** The folder with links resolved: one skill linked into several agents is one skill. */
  realDir: string;
}

const readLocalSkill = async (dir: string, roots: string[]): Promise<LocalSkill | undefined> => {
  try {
    const realDir = await realpath(dir);
    const { description, name } = readFrontMatter(
      await readFile(path.join(realDir, SKILL_MD), 'utf8'),
    );
    return {
      ...(description && { description }),
      dir,
      ...(!roots.some((root) => isWithin(root, realDir)) && { linkTarget: realDir }),
      name: name ?? path.basename(dir),
      realDir,
    };
  } catch {
    return undefined;
  }
};

/** Every skill installed for this user, once each. */
export const scanLocalSkills = async (home: string): Promise<LocalSkill[]> => {
  const present = await Promise.all(
    SKILL_DIRS.map(async (relative) => {
      const dir = path.join(home, relative);
      return { dir, real: await realpath(dir).catch(() => undefined) };
    }),
  );
  const roots = present.flatMap(({ real }) => (real ? [real] : []));

  const found = new Map<string, LocalSkill>();
  for (const { dir, real } of present) {
    if (!real) continue;
    const entries = await readdir(real, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith('.') || entry.name === CLAUDE_SYNCED_DIR) continue;
      const skill = await readLocalSkill(path.join(dir, entry.name), roots);
      if (skill && !found.has(skill.realDir)) found.set(skill.realDir, skill);
    }
  }
  return [...found.values()];
};

/** A skill named by its folder, wherever that is. */
export const openLocalSkill = async (dir: string): Promise<LocalSkill> => {
  const resolved = path.resolve(dir);
  const skill = await readLocalSkill(resolved, [await realpath(resolved).catch(() => resolved)]);
  if (!skill) throw new Error(`No ${SKILL_MD} in ${resolved}`);
  return skill;
};

export const localFingerprint = async ({ realDir }: LocalSkill): Promise<string> =>
  fingerprint((await readSkillFolder(realDir)).files);
