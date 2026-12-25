import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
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

const exists = (target: string) =>
  lstat(target).then(
    () => true,
    () => false,
  );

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

/** Undoes what was done so far, last first. */
type Undo = (() => Promise<unknown>)[];

/** Removes folders that hold no file at all; one that does hold something refuses. */
const removeEmptyFolder = async (dir: string, undo: Undo): Promise<void> => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory())
      throw new Error(`${dir} holds ${entry.name}, so no file can replace it`);
    await removeEmptyFolder(path.join(dir, entry.name), undo);
  }
  await rmdir(dir);
  undo.push(() => mkdir(dir));
};

/**
 * Makes a folder hold exactly `files`, apart from what a skill never carries
 * (`node_modules`, `.git`, …), which stays. `previous` names the files the
 * folder had: the ones no longer in the skill are removed.
 *
 * All or nothing: every path is checked and every file is written beside the
 * folder first, and what is replaced is kept there until the last file is in.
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

  // Beside the folder, so moving a file is a rename; hidden, so no agent lists it.
  const staging = await mkdtemp(path.join(path.dirname(root), '.lh-skill-'));
  const undo: Undo = [];
  let kept = 0;
  const setAside = async (target: string) => {
    const aside = path.join(staging, `old-${kept++}`);
    await rename(target, aside);
    undo.push(() => rename(aside, target));
  };

  try {
    const staged: [string, string][] = [];
    for (const [name, content] of files) {
      const file = path.join(staging, `new-${staged.length}`);
      await writeFile(file, content);
      if (isScript(content)) await chmod(file, 0o755);
      staged.push([name, file]);
    }

    for (const name of previous) {
      const target = path.join(root, name);
      if (files.has(name) || !(await staysInside(root, name)) || !(await exists(target))) continue;
      await setAside(target);
      for (let folder = path.dirname(target); folder !== root; folder = path.dirname(folder)) {
        const emptied = folder;
        const removed = await rmdir(emptied).then(
          () => true,
          () => false,
        );
        if (!removed) break;
        undo.push(() => mkdir(emptied));
      }
    }

    for (const [name, file] of staged) {
      const target = path.join(root, name);
      const created = await mkdir(path.dirname(target), { recursive: true });
      if (created) undo.push(() => rm(created, { force: true, recursive: true }));
      const current = await lstat(target).catch(() => undefined);
      if (current?.isDirectory()) await removeEmptyFolder(target, undo);
      else if (current) await setAside(target);
      await rename(file, target);
      undo.push(() => rm(target, { force: true }));
    }
  } catch (error) {
    for (const step of undo.reverse()) {
      await step().catch((failure: unknown) => {
        throw new Error(`The folder could not be restored; its files are in ${staging}`, {
          cause: failure,
        });
      });
    }
    await rm(staging, { force: true, recursive: true });
    throw error;
  }
  await rm(staging, { force: true, recursive: true });
};

/** Copies a folder aside before its local changes are given up. Returns where. */
export const backUpFolder = async (dir: string, backupRoot: string): Promise<string> => {
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const target = path.join(backupRoot, `${path.basename(dir)}-${stamp}`);
  await mkdir(backupRoot, { recursive: true });
  await cp(dir, target, { recursive: true, verbatimSymlinks: true });
  return target;
};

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
