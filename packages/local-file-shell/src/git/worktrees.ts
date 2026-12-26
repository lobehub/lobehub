import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { createLogger } from '../logger';
import { isInvalidBranchRef, qualifyStartPoint } from './branches';
import { getGitWorkingTreeStatus } from './info';
import { isValidOwnerToken, readOwnerMarker, writeOwnerMarker } from './ownerMarker';
import {
  readPendingBranchReceipt,
  removePendingBranchReceipt,
  writePendingBranchReceipt,
} from './pendingBranch';
import type {
  GitAddWorktreeResult,
  GitRemoveWorktreeResult,
  GitWorkingTreeStatus,
  GitWorktreeListItem,
} from './types';

const execFileAsync = promisify(execFile);
const log = createLogger('local-file-shell:git:worktrees');

/**
 * `git worktree add` writes the whole working tree, which on a large repo with
 * a cold cache (or a busy disk) can take ~30s on its own. The server waits
 * longer than this (`addGitWorktree` in the device gateway), so the device's
 * own answer arrives before the server gives up.
 */
const ADD_WORKTREE_TIMEOUT_MS = 60_000;

const normalizeBranchRef = (ref: string): string =>
  ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;

const safeRealpath = async (target: string): Promise<string> => {
  try {
    return await realpath(target);
  } catch {
    return path.resolve(target);
  }
};

interface ParsedWorktree {
  bare?: boolean;
  branch?: string;
  detached?: boolean;
  head?: string;
  locked?: boolean;
  lockReason?: string;
  path: string;
  prunable?: boolean;
  pruneReason?: string;
}

export const parseGitWorktreeList = (stdout: string): ParsedWorktree[] => {
  const records: ParsedWorktree[] = [];
  let current: ParsedWorktree | undefined;

  for (const token of stdout.split('\0')) {
    if (!token) {
      if (current) {
        records.push(current);
        current = undefined;
      }
      continue;
    }

    const [key, ...rest] = token.split(' ');
    const value = rest.join(' ');

    if (key === 'worktree') {
      if (current) records.push(current);
      current = { path: value };
      continue;
    }

    if (!current) continue;

    switch (key) {
      case 'HEAD': {
        current.head = value;
        break;
      }
      case 'bare': {
        current.bare = true;
        break;
      }
      case 'branch': {
        current.branch = normalizeBranchRef(value);
        break;
      }
      case 'detached': {
        current.detached = true;
        break;
      }
      case 'locked': {
        current.locked = true;
        current.lockReason = value || undefined;
        break;
      }
      case 'prunable': {
        current.prunable = true;
        current.pruneReason = value || undefined;
        break;
      }
    }
  }

  if (current) records.push(current);
  return records;
};

const readStatus = async (worktree: ParsedWorktree): Promise<GitWorkingTreeStatus | undefined> => {
  if (worktree.bare || worktree.prunable) return undefined;
  return getGitWorkingTreeStatus(worktree.path);
};

export const listGitWorktrees = async (dirPath: string): Promise<GitWorktreeListItem[]> => {
  try {
    const [{ stdout: rootStdout }, { stdout }] = await Promise.all([
      execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd: dirPath, timeout: 5000 }),
      execFileAsync('git', ['worktree', 'list', '--porcelain', '-z'], {
        cwd: dirPath,
        timeout: 5000,
      }),
    ]);

    const currentRoot = await safeRealpath(rootStdout.trim());
    const parsed = parseGitWorktreeList(stdout);
    const statuses = await Promise.all(parsed.map(readStatus));

    return Promise.all(
      parsed.map(async (worktree, index): Promise<GitWorktreeListItem> => {
        const worktreePath = await safeRealpath(worktree.path);
        return {
          ...worktree,
          current: worktreePath === currentRoot,
          path: worktree.path,
          status: statuses[index],
        };
      }),
    );
  } catch {
    return [];
  }
};

const findListedWorktree = async (
  dirPath: string,
  worktreePath: string,
): Promise<GitWorktreeListItem | undefined> => {
  const targetPath = await safeRealpath(worktreePath);
  const worktrees = await listGitWorktrees(dirPath);

  for (const worktree of worktrees) {
    if ((await safeRealpath(worktree.path)) === targetPath) return worktree;
  }
};

export const removeGitWorktree = async (payload: {
  path: string;
  worktreePath: string;
}): Promise<GitRemoveWorktreeResult> => {
  const { path: dirPath, worktreePath } = payload;
  if (!dirPath?.trim()) return { error: 'Working directory is required', success: false };
  if (!worktreePath?.trim()) return { error: 'Worktree path is required', success: false };

  const worktree = await findListedWorktree(dirPath, worktreePath);
  if (!worktree) return { error: 'Worktree not found', success: false };
  if (worktree.current) return { error: 'Cannot remove the current worktree', success: false };
  if (worktree.bare) return { error: 'Cannot remove the bare worktree', success: false };

  try {
    await execFileAsync('git', ['worktree', 'remove', worktree.path], {
      cwd: dirPath,
      timeout: 30_000,
    });
    return { success: true };
  } catch (error: any) {
    const stderr: string = (error?.stderr ?? error?.message ?? '').toString().trim();
    return { error: stderr || 'git worktree remove failed', success: false };
  }
};

/**
 * Adds still running on this device, by resolved target path. A retry of the
 * same request can arrive while the first `git worktree add` is still writing
 * the files (the server stopped waiting, the connection dropped); it waits for
 * that add to finish and then picks up its result, instead of finding a
 * half-written folder.
 */
const addsInFlight = new Map<string, Promise<unknown>>();

const runExclusiveAdd = async <T>(worktreePath: string, work: () => Promise<T>): Promise<T> => {
  const key = path.resolve(worktreePath);
  const previous = addsInFlight.get(key);
  const running = (async () => {
    if (previous) await previous.catch(() => undefined);
    return work();
  })();
  addsInFlight.set(key, running);
  try {
    return await running;
  } finally {
    if (addsInFlight.get(key) === running) addsInFlight.delete(key);
  }
};

const gitQuiet = async (cwd: string, args: string[]) =>
  (await execFileAsync('git', args, { cwd, timeout: 15_000 })).stdout;

/** The registration git holds for this exact path, without reading any working tree status. */
const findRegistration = async (dirPath: string, worktreePath: string) => {
  const target = await safeRealpath(worktreePath);
  const listed = parseGitWorktreeList(
    await gitQuiet(dirPath, ['worktree', 'list', '--porcelain', '-z']),
  );
  for (const worktree of listed) {
    if ((await safeRealpath(worktree.path)) === target) return worktree;
  }
};

/**
 * `git worktree add` locks the new worktree as `initializing` until the
 * checkout finishes. git translates the reason, so adds run under the C locale
 * (`addEnv`) to keep it matchable.
 */
const isInitializing = (worktree: ParsedWorktree) =>
  !!worktree.locked && worktree.lockReason === 'initializing';

/**
 * How old an `initializing` lock must be before its add counts as abandoned.
 * The map above only knows this process's adds: after the device process
 * restarts, a `git worktree add` the previous one spawned may still be
 * checking out, with no timeout left to stop it. No checkout runs this long,
 * so an older lock was cut short by a crash or kill and never held any work.
 */
const ABANDONED_ADD_AFTER_MS = 10 * 60 * 1000;

/** When git wrote the `locked` file of the registration for this path, if it can be found. */
const lockWrittenAt = async (dirPath: string, worktreePath: string) => {
  const common = path.resolve(
    dirPath,
    (await gitQuiet(dirPath, ['rev-parse', '--git-common-dir'])).trim(),
  );
  const target = await safeRealpath(worktreePath);
  const adminRoot = path.join(common, 'worktrees');
  for (const name of await readdir(adminRoot)) {
    const admin = path.join(adminRoot, name);
    const gitdir = await readFile(path.join(admin, 'gitdir'), 'utf8').catch(() => '');
    // `gitdir` names the worktree's `.git` file.
    if (gitdir && (await safeRealpath(path.dirname(gitdir.trim()))) === target)
      return (await stat(path.join(admin, 'locked'))).mtimeMs;
  }
};

/** An unknown lock age counts as recent: removing a live add would break it. */
const isAbandonedAdd = async (dirPath: string, worktree: ParsedWorktree) => {
  if (!isInitializing(worktree)) return false;
  const writtenAt = await lockWrittenAt(dirPath, worktree.path).catch(() => undefined);
  return writtenAt !== undefined && Date.now() - writtenAt > ABANDONED_ADD_AFTER_MS;
};

/** git writes the lock reason in the user's language; keep this module's own adds in English. */
const addEnv = () => ({ ...process.env, LC_ALL: 'C' });

const branchExists = async (dirPath: string, branch: string) =>
  gitQuiet(dirPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );

/** `branch` holds no commit that `base` lacks (exit 1 means it does; anything else is unknown). */
const isContainedIn = async (dirPath: string, branch: string, base: string) =>
  gitQuiet(dirPath, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, base]).then(
    () => true,
    () => false,
  );

type OwnedRetry =
  | { result: GitAddWorktreeResult }
  | {
      /** The branch already exists before this attempt. */
      branchExists: boolean;
      /** The branch an earlier attempt created is left over: move it to the start point. */
      resetBranch: boolean;
    };

/**
 * An app-created worktree's branch and path are fixed when the request is
 * saved, so a retry of that request may meet what an earlier attempt left:
 *
 * - the finished checkout with this request's receipt: reused as is;
 * - the finished checkout without a receipt (the receipt write was lost):
 *   adopted, since nothing else names this branch at this path;
 * - a checkout cut short (`locked initializing`, the folder possibly gone):
 *   once the lock is old enough to rule out a live add, its registration and
 *   partial folder are dropped and the add runs again;
 * - only the branch (git removes the folder of an add it was killed in, but
 *   keeps the branch it created first): checked out again from the start
 *   point, provided this request's pending-branch receipt names it
 *   (`pendingBranch.ts`) and it holds no commit of its own.
 *
 * Anything else keeps the plain add's answer.
 */
const prepareOwnedRetry = async ({
  branch,
  dirPath,
  ownerToken,
  start,
  startPoint,
  worktreePath,
}: {
  branch: string;
  dirPath: string;
  ownerToken: string;
  start?: string;
  startPoint?: string;
  worktreePath: string;
}): Promise<OwnedRetry> => {
  const folderExists = existsSync(worktreePath);
  const ownBranchExists = await branchExists(dirPath, branch);
  if (!folderExists && !ownBranchExists) return { branchExists: false, resetBranch: false };

  const registered = await findRegistration(dirPath, worktreePath).catch(() => undefined);
  const onBranch = registered?.branch === branch;

  // A locked worktree is never adopted: it may be an add cut short under another locale.
  if (folderExists && onBranch && !registered.prunable && !registered.locked) {
    const marker = await readOwnerMarker(registered.path).then(
      (value) => ({ value }),
      () => undefined,
    );
    if (marker && (marker.value === ownerToken || marker.value === undefined)) {
      if (marker.value === undefined) {
        log.info('[addGitWorktree] adopting a checkout whose receipt was never written', {
          branch,
          worktreePath: registered.path,
        });
        try {
          await writeOwnerMarker(registered.path, ownerToken);
        } catch (error: any) {
          return {
            result: {
              error: `Worktree created, but its ownership receipt could not be written: ${error?.message ?? error}`,
              success: false,
              worktreePath: registered.path,
            },
          };
        }
      }
      return {
        result: {
          ownerToken,
          ...(startPoint && { startPoint }),
          success: true,
          worktreePath: registered.path,
        },
      };
    }
  }

  if (
    onBranch &&
    !registered.prunable &&
    isInitializing(registered) &&
    !(await isAbandonedAdd(dirPath, registered))
  )
    return {
      result: {
        error: `A worktree add at ${worktreePath} may still be running; try again shortly`,
        success: false,
      },
    };

  if (onBranch && (registered.prunable || isInitializing(registered))) {
    log.info('[addGitWorktree] dropping the leftover of an interrupted add', {
      branch,
      worktreePath: registered.path,
    });
    try {
      // `--force` twice: the leftover is still locked as `initializing`.
      await gitQuiet(dirPath, ['worktree', 'remove', '--force', '--force', registered.path]);
    } catch (error: any) {
      const reason = (error?.stderr ?? error?.message ?? '').toString().trim();
      return {
        result: {
          error: `Could not remove the leftover of an interrupted worktree add at ${worktreePath}: ${reason || 'git worktree remove failed'}`,
          success: false,
        },
      };
    }
  }

  if (existsSync(worktreePath))
    return { result: { error: `Worktree folder already exists: ${worktreePath}`, success: false } };
  // A same-named branch someone else made is never repointed: only this request's receipt counts.
  const resetBranch =
    ownBranchExists &&
    (await readPendingBranchReceipt(dirPath, branch)) === ownerToken &&
    (await isContainedIn(dirPath, branch, start ?? 'HEAD'));
  if (resetBranch)
    log.info('[addGitWorktree] checking out the branch an interrupted add left', { branch });
  return { branchExists: ownBranchExists, resetBranch };
};

/**
 * Add a linked worktree checked out on a fresh branch, mirroring the branch
 * switcher's "create branch" flow (`git worktree add -b <branch> <path>`). The
 * new branch forks from `startPoint` when given (echoed back on success, so a
 * caller can tell an older device that ignored it and forked from HEAD), else
 * from the repo's current HEAD; the caller supplies the target
 * directory (`deriveWorktreePath`, under `~/.lobehub/worktrees/`). The missing
 * parent folders are created first, and an existing target or an unwritable
 * root is reported as such instead of git's generic failure. Returns the
 * created path on success so the UI can switch into it.
 *
 * With an `ownerToken` the request is the app's own and may be a retry: what
 * an earlier attempt left behind is picked up instead of refused (see
 * `prepareOwnedRetry`).
 */
export const addGitWorktree = async (payload: {
  branch: string;
  /**
   * Set when the app creates the worktree for a conversation: written into the
   * worktree's git admin dir as its creation receipt (`ownedWorktree.ts`), and
   * echoed back so the caller knows this device recorded it.
   */
  ownerToken?: string;
  path: string;
  startPoint?: string;
  worktreePath: string;
}): Promise<GitAddWorktreeResult> => {
  const { path: dirPath, branch, ownerToken, startPoint, worktreePath } = payload;
  if (ownerToken !== undefined && !isValidOwnerToken(ownerToken))
    return { error: 'Invalid owner token', success: false };
  if (!dirPath?.trim()) return { error: 'Working directory is required', success: false };
  if (!branch?.trim()) return { error: 'Branch name is required', success: false };
  if (!worktreePath?.trim()) return { error: 'Worktree path is required', success: false };
  if (isInvalidBranchRef(branch))
    return { error: `Invalid branch name: ${branch}`, success: false };
  if (startPoint !== undefined && (!startPoint.trim() || isInvalidBranchRef(startPoint)))
    return { error: `Invalid start point: ${startPoint}`, success: false };

  if (!path.isAbsolute(worktreePath))
    return { error: `Worktree path must be absolute: ${worktreePath}`, success: false };

  return runExclusiveAdd(worktreePath, async (): Promise<GitAddWorktreeResult> => {
    const start = startPoint ? await qualifyStartPoint(dirPath, startPoint) : undefined;
    let resetBranch = false;
    if (ownerToken) {
      const retry = await prepareOwnedRetry({
        branch: normalizeBranchRef(branch),
        dirPath,
        ownerToken,
        start,
        startPoint,
        worktreePath,
      });
      if ('result' in retry) {
        if (retry.result.success)
          await removePendingBranchReceipt(dirPath, normalizeBranchRef(branch)).catch(() => {});
        return retry.result;
      }
      resetBranch = retry.resetBranch;
      if (!retry.branchExists) {
        try {
          await writePendingBranchReceipt(dirPath, normalizeBranchRef(branch), ownerToken);
        } catch (error) {
          // Only a later retry depends on it, and it then refuses the leftover branch as before.
          log.warn('[addGitWorktree] could not write the pending-branch receipt', {
            branch,
            error,
          });
        }
      }
    } else if (existsSync(worktreePath)) {
      return { error: `Worktree folder already exists: ${worktreePath}`, success: false };
    }

    const parent = path.dirname(worktreePath);
    try {
      await mkdir(parent, { recursive: true });
    } catch (error: any) {
      const reason = error?.code ?? error?.message ?? 'unknown error';
      return { error: `Cannot create worktree folder ${parent}: ${reason}`, success: false };
    }

    try {
      await execFileAsync(
        'git',
        [
          'worktree',
          'add',
          resetBranch ? '-B' : '-b',
          branch,
          worktreePath,
          ...(start ? [start] : []),
        ],
        { cwd: dirPath, env: addEnv(), timeout: ADD_WORKTREE_TIMEOUT_MS },
      );
      // The receipt is what lets this conversation clean the worktree up later;
      // without it a later cleanup refuses, so report it as part of the add.
      if (ownerToken) {
        try {
          await writeOwnerMarker(worktreePath, ownerToken);
        } catch (error: any) {
          return {
            error: `Worktree created, but its ownership receipt could not be written: ${error?.message ?? error}`,
            success: false,
            worktreePath,
          };
        }
        await removePendingBranchReceipt(dirPath, normalizeBranchRef(branch)).catch(() => {});
      }
      return {
        ...(ownerToken && { ownerToken }),
        ...(startPoint && { startPoint }),
        success: true,
        worktreePath,
      };
    } catch (error: any) {
      const stderr: string = (error?.stderr ?? error?.message ?? '').toString().trim();
      // Keep the receipt only for a branch this add created before it stopped. A branch git
      // refused as already existing was made by someone else in the meantime.
      if (
        ownerToken &&
        !resetBranch &&
        (/already exists/.test(stderr) ||
          !(await branchExists(dirPath, normalizeBranchRef(branch))))
      )
        await removePendingBranchReceipt(dirPath, normalizeBranchRef(branch)).catch(() => {});
      return { error: stderr || 'git worktree add failed', success: false };
    }
  });
};
