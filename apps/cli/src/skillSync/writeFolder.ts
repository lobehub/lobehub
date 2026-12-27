import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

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

/** A place for a copy; two folders of one name can be put aside in the same millisecond. */
const freeBackupPath = async (dir: string, backupRoot: string): Promise<string> => {
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const base = path.join(backupRoot, `${path.basename(dir)}-${stamp}`);
  for (let index = 1; ; index += 1) {
    const target = index === 1 ? base : `${base}-${index}`;
    if (!(await exists(target))) return target;
  }
};

/** Copies a folder aside before its local changes are given up. Returns where. */
export const backUpFolder = async (dir: string, backupRoot: string): Promise<string> => {
  const target = await freeBackupPath(dir, backupRoot);
  await mkdir(backupRoot, { recursive: true });
  await cp(dir, target, { recursive: true, verbatimSymlinks: true });
  return target;
};

/** Puts another link in the place of `link`, which stays as it is when that fails. */
const replaceLink = async (link: string, target: string, type: 'dir' | 'file' | 'junction') => {
  const staging = await mkdtemp(path.join(path.dirname(link), '.lh-link-'));
  try {
    const next = path.join(staging, 'link');
    await symlink(target, next, type);
    await unlink(link);
    await rename(next, link);
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
};

/**
 * Rewrites the links in a folder that a move would break, so that they lead to the same
 * place before and after it: one back into the folder becomes relative to it, and one
 * that climbs out of it absolute. Returns the junctions, by path in the folder: they take
 * only an absolute target, so they can be set only where the folder ends up.
 */
const makeMovable = async (root: string, folder = root): Promise<[string, string][]> => {
  const junctions: [string, string][] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const link = path.join(folder, entry.name);
    if (entry.isDirectory()) junctions.push(...(await makeMovable(root, link)));
    if (!entry.isSymbolicLink()) continue;
    const text = await readlink(link);
    const real = await realpath(link).catch(() => undefined);
    // It leads nowhere already.
    if (!real) continue;
    // The path as written keeps the links on its way, such as one to a current version.
    const written = path.resolve(folder, text);
    const same = (await realpath(written).catch(() => undefined)) === real;
    const target = same && (isWithin(root, written) || !isWithin(root, real)) ? written : real;
    const type = (await stat(real)).isDirectory() ? 'dir' : 'file';
    if (!isWithin(root, target)) {
      if (!path.isAbsolute(text)) await replaceLink(link, target, type);
      continue;
    }
    const inside = path.relative(folder, target) || '.';
    if (path.normalize(text) === inside) continue;
    if (process.platform === 'win32' && type === 'dir')
      junctions.push([path.relative(root, link), path.relative(root, target)]);
    else await replaceLink(link, inside, type);
  }
  return junctions;
};

/** Moves a skill's folder with everything in it, also what a skill never carries. */
export const moveFolder = async (from: string, to: string) => {
  await mkdir(path.dirname(to), { recursive: true });
  const junctions = await makeMovable(from);
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    // The home folder may span disks.
    await cp(from, to, { recursive: true, verbatimSymlinks: true });
    await rm(from, { force: true, recursive: true });
  }
  for (const [link, target] of junctions)
    await replaceLink(path.join(to, link), path.join(to, target), 'junction');
};

/** Takes a folder away for good, as far as agents can see. Returns where it is kept. */
export const setFolderAside = async (dir: string, backupRoot: string): Promise<string> => {
  const target = await freeBackupPath(dir, backupRoot);
  await moveFolder(dir, target);
  return target;
};

/** What an entry of a skills folder is, without following it. */
export const entryKind = async (
  target: string,
): Promise<'broken-link' | 'folder' | 'link' | undefined> => {
  const info = await lstat(target).catch(() => undefined);
  if (!info) return;
  if (!info.isSymbolicLink()) return 'folder';
  return (await realpath(target).catch(() => undefined)) ? 'link' : 'broken-link';
};

/** Links `folder/entry` to a skill, one by one: linking a whole folder would mix in others. */
export const linkSkill = async (folder: string, entry: string, skillDir: string) => {
  await mkdir(folder, { recursive: true });
  const link = path.join(folder, entry);
  if ((await entryKind(link)) === 'broken-link') await unlink(link);
  // A junction needs no administrator rights on Windows, but takes only an absolute target.
  if (process.platform === 'win32') await symlink(skillDir, link, 'junction');
  else await symlink(path.relative(await realpath(folder), skillDir), link);
};

/** Removes a link, never what it leads to. */
export const unlinkSkill = (link: string) => unlink(link);
