import type { WorkingDirEntry } from '@lobechat/types';

import { getWorkingDirectoryPathString } from '@/helpers/workingDirectoryPath';

const getEntryEffectivePath = (entry: WorkingDirEntry) =>
  getWorkingDirectoryPathString(entry.git?.activeWorktree) ??
  getWorkingDirectoryPathString(entry.path);

/**
 * The device `workingDirs` entry that describes `path`: the one whose effective
 * checkout (its selected worktree, else its source) is `path`, otherwise the one
 * whose source repo is.
 *
 * An entry remembers the repo's last selected worktree, but a conversation can
 * still run in the source checkout (the agent's directory names the source).
 * Matching the effective checkout alone then finds nothing, so the composer
 * loses the repo type and drops the whole branch cluster, worktree toggle
 * included, while `useRepoType` (which also matches the source) still knows it.
 */
export const findWorkingDirEntry = (
  dirs: WorkingDirEntry[],
  path: string | undefined,
): WorkingDirEntry | undefined => {
  if (!path) return undefined;
  return (
    dirs.find((entry) => getEntryEffectivePath(entry) === path) ??
    dirs.find((entry) => getWorkingDirectoryPathString(entry.path) === path)
  );
};
