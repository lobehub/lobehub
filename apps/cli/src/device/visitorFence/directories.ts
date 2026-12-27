import { lstat, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type {
  VisitorDirectoriesResult,
  VisitorDirectoryUsage,
  VisitorFence,
} from '@lobechat/types';
import { VISITOR_DIRECTORIES_FOLDER } from '@lobechat/types';

import { resolveCliDirName } from '../../constants/identity';

/** The most one visitor may store with one Agent. */
export const VISITOR_DISK_LIMIT_BYTES = 2 * 1024 ** 3;

const ID = /^[\w-]{1,128}$/;

const assertId = (id: unknown): string => {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid visitor directory id');
  return id;
};

const agentRoot = (agentId: string, home = os.homedir()) =>
  path.join(home, VISITOR_DIRECTORIES_FOLDER, assertId(agentId));

export const visitorRoot = (
  { agentId, visitorUserId }: Pick<VisitorFence, 'agentId' | 'visitorUserId'>,
  home?: string,
) => path.join(agentRoot(agentId, home), assertId(visitorUserId));

const contains = (parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/**
 * The shared directories as the fence may open them. The owner names them, so
 * this only stops a mistake that would undo the fence: a directory that holds
 * the home directory, the visitors' own directories, or the machine's sign-ins.
 */
export const resolveSharedPaths = async (
  sharedPaths: readonly string[],
  home = os.homedir(),
): Promise<string[]> => {
  const realHome = await realpath(home);
  const closed = [
    path.join(realHome, VISITOR_DIRECTORIES_FOLDER),
    ...[resolveCliDirName(), '.ssh', '.claude', '.codex', '.config', '.rc', '.aws', '.gnupg'].map(
      (name) => path.join(realHome, name),
    ),
    '/proc',
    '/run',
    '/sys',
  ];
  const resolved: string[] = [];
  for (const shared of sharedPaths) {
    const expanded = shared.replace(/^~(?=\/|$)/, home);
    if (!path.isAbsolute(expanded))
      throw new Error(`Shared directory is not an absolute path: ${shared}`);
    // A shared directory the owner has since deleted takes nothing else with it.
    const real = await realpath(expanded).catch(() => undefined);
    if (!real || !(await stat(real)).isDirectory()) continue;
    if (
      contains(real, realHome) ||
      closed.some((item) => contains(item, real) || contains(real, item))
    )
      throw new Error(`This directory cannot be shared with visitors: ${shared}`);
    resolved.push(real);
  }
  return resolved;
};

/** Creates the visitor's directory; every level must be a real directory, never a link. */
export const ensureVisitorRoot = async (
  fence: Pick<VisitorFence, 'agentId' | 'visitorUserId'>,
  home = os.homedir(),
): Promise<string> => {
  const root = path.join(await realpath(home), path.relative(home, visitorRoot(fence, home)));
  await mkdir(path.join(root, '.tmp'), { mode: 0o700, recursive: true });
  for (const level of [path.dirname(path.dirname(root)), path.dirname(root), root])
    if (!(await lstat(level)).isDirectory()) throw new Error('Visitor directory is not usable');
  return root;
};

const measure = async (directory: string): Promise<{ bytes: number; changedAt: number }> => {
  let bytes = 0;
  let changedAt = 0;
  const queue = [directory];
  while (queue.length > 0) {
    const current = queue.pop()!;
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      const info = await lstat(target).catch(() => undefined);
      if (!info) continue;
      bytes += Math.max(info.blocks * 512, 4096);
      changedAt = Math.max(changedAt, info.mtimeMs);
      if (entry.isDirectory()) queue.push(target);
    }
  }
  return { bytes, changedAt };
};

/** Every visitor's directory with an Agent, largest first. */
export const listVisitorDirectories = async (
  { agentId }: { agentId: string },
  home?: string,
): Promise<Pick<VisitorDirectoriesResult, 'directories' | 'limitBytes'>> => {
  const root = agentRoot(agentId, home);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const directories: VisitorDirectoryUsage[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !ID.test(entry.name)) continue;
    const directory = path.join(root, entry.name);
    const { bytes, changedAt } = await measure(directory);
    directories.push({
      bytes,
      updatedAt: new Date(changedAt || (await stat(directory)).mtimeMs).toISOString(),
      visitorUserId: entry.name,
    });
  }
  return {
    directories: directories.sort((a, b) => b.bytes - a.bytes),
    limitBytes: VISITOR_DISK_LIMIT_BYTES,
  };
};

/** Deletes one visitor's directory. `rm` removes links themselves, never what they point at. */
export const removeVisitorDirectory = async (
  fence: Pick<VisitorFence, 'agentId' | 'visitorUserId'>,
  home?: string,
): Promise<void> => {
  await rm(visitorRoot(fence, home), { force: true, recursive: true });
};
