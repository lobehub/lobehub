import {
  chmod,
  cp,
  lstat,
  mkdir,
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

/**
 * Makes a folder hold exactly `files`, apart from what a skill never carries
 * (`node_modules`, `.git`, …), which stays. `previous` names the files the
 * folder had: the ones no longer in the skill are removed.
 */
export const writeSkillFolder = async (
  dir: string,
  files: SkillFiles,
  previous: Iterable<string> = [],
) => {
  await mkdir(dir, { recursive: true });
  const root = await realpath(dir);

  /** The parent as it really is on disk: a link there must not lead the write elsewhere. */
  const parentOf = async (relativePath: string, create: boolean) => {
    const parent = path.join(root, path.dirname(relativePath));
    if (create) await mkdir(parent, { recursive: true });
    const real = await realpath(parent).catch(() => undefined);
    return real && isWithin(root, real) ? real : undefined;
  };

  for (const name of previous) {
    if (files.has(name)) continue;
    const parent = await parentOf(name, false);
    if (!parent) continue;
    await rm(path.join(parent, path.basename(name)), { force: true });
    for (let folder = parent; folder !== root; folder = path.dirname(folder)) {
      const removed = await rmdir(folder).then(
        () => true,
        () => false,
      );
      if (!removed) break;
    }
  }

  for (const [name, content] of files) {
    const parent = await parentOf(name, true);
    if (!parent) throw new Error(`${name} would be written outside the skill's folder`);
    const target = path.join(parent, path.basename(name));
    const staged = `${target}.lh-${process.pid}`;
    await writeFile(staged, content);
    if (isScript(content)) await chmod(staged, 0o755);
    await rename(staged, target);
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
