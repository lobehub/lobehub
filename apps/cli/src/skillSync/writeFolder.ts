import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { CLAUDE_SKILLS_DIR } from './local';
import { isWithin, type SkillFiles } from './package';

const SHEBANG = [0x23, 0x21];
const isScript = (content: Uint8Array) => SHEBANG.every((byte, index) => content[index] === byte);

/** Whether `relativePath` stays inside `root` on disk, following the links already there. */
const staysInside = async (root: string, relativePath: string): Promise<boolean> => {
  let folder = root;
  for (const segment of relativePath.split('/').slice(0, -1)) {
    folder = path.join(folder, segment);
    const info = await lstat(folder).catch(() => undefined);
    // Nothing there yet: what gets created below cannot lead elsewhere.
    if (!info) return true;
    if (!info.isSymbolicLink()) continue;
    const real = await realpath(folder).catch(() => undefined);
    if (!real || !isWithin(root, real)) return false;
    folder = real;
  }
  return true;
};

/**
 * Makes a folder hold exactly `files`, apart from what a skill never carries
 * (`node_modules`, `.git`, …), which stays. `previous` names the files the
 * folder had: the ones no longer in the skill are removed. Every path is checked
 * and every file is written beside the folder first, so a package that cannot be
 * installed leaves the folder as it was.
 */
export const writeSkillFolder = async (
  dir: string,
  files: SkillFiles,
  previous: Iterable<string> = [],
) => {
  await mkdir(dir, { recursive: true });
  const root = await realpath(dir);
  for (const name of files.keys()) {
    if (!(await staysInside(root, name)))
      throw new Error(`${name} would be written outside the skill's folder`);
  }

  // Beside the folder, so moving a file in is a rename; hidden, so no agent lists it.
  const staging = await mkdtemp(path.join(path.dirname(root), '.lh-skill-'));
  try {
    const staged: [string, string][] = [];
    for (const [name, content] of files) {
      const file = path.join(staging, String(staged.length));
      await writeFile(file, content);
      if (isScript(content)) await chmod(file, 0o755);
      staged.push([name, file]);
    }

    for (const name of previous) {
      if (files.has(name) || !(await staysInside(root, name))) continue;
      const target = path.join(root, name);
      await rm(target, { force: true });
      for (let folder = path.dirname(target); folder !== root; folder = path.dirname(folder)) {
        const removed = await rmdir(folder).then(
          () => true,
          () => false,
        );
        if (!removed) break;
      }
    }

    for (const [name, file] of staged) {
      const target = path.join(root, name);
      await mkdir(path.dirname(target), { recursive: true });
      await rename(file, target);
    }
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
};

/** Copies a folder aside before its local changes are given up. Returns where. */
export const backUpFolder = async (dir: string, backupRoot: string): Promise<string> => {
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const target = path.join(backupRoot, `${path.basename(dir)}-${stamp}`);
  await mkdir(backupRoot, { recursive: true });
  await cp(dir, target, { recursive: true, verbatimSymlinks: true });
  return target;
};

const exists = (target: string) =>
  lstat(target).then(
    () => true,
    () => false,
  );

/**
 * Claude Code does not read the shared folder, so a skill written there is also
 * linked into Claude Code's own, one by one: linking the whole folder would mix
 * in what Claude Code downloads there itself. Does nothing without Claude Code,
 * or when the name is taken.
 */
export const linkIntoClaude = async (home: string, dir: string): Promise<string | undefined> => {
  if (!(await exists(path.join(home, path.dirname(CLAUDE_SKILLS_DIR))))) return;
  const folder = path.join(home, CLAUDE_SKILLS_DIR);
  await mkdir(folder, { recursive: true });
  const link = path.join(folder, path.basename(dir));
  if (await exists(link)) return;
  // A junction needs no administrator rights on Windows, but takes only an absolute target.
  if (process.platform === 'win32') await symlink(dir, link, 'junction');
  else await symlink(path.relative(await realpath(folder), dir), link);
  return link;
};
