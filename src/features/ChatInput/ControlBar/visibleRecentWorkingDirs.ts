import type { WorkingDirEntry } from '@lobechat/types';
import { dropTopicWorktree, isCentralWorktreePath } from '@lobechat/types';

/**
 * The recent directories the picker lists. Worktrees under the central root
 * (`~/.lobehub/worktrees/…`) are left out: runs create them per topic or
 * Channel Thread and record them as recents so the device keeps approving file
 * access there, but they are not places a person picks a new conversation in,
 * and they would crowd out the real repositories. A worktree folder someone
 * picked as the selected directory itself stays listed, so that row never
 * disappears (the selection normally resolves to the repository, not the
 * topic's active worktree).
 *
 * A row stands for its source directory, so a worktree the app created for some
 * earlier topic is dropped from it: picking the row would otherwise start the
 * new conversation in that topic's worktree. Picking it also saves the entry
 * clean again.
 */
export const visibleRecentWorkingDirs = (
  recents: WorkingDirEntry[],
  selectedDir?: string,
): WorkingDirEntry[] =>
  recents
    .filter((entry) => entry.path === selectedDir || !isCentralWorktreePath(entry.path))
    .map(dropTopicWorktree);
