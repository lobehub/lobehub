import { describe, expect, it } from 'vitest';

import { visibleRecentWorkingDirs } from './visibleRecentWorkingDirs';

const repo = { path: '/Users/me/code/lobehub', repoType: 'git' as const };
const channelWorktree = {
  path: '/Users/me/.lobehub/worktrees/lobot-mobile-380e93a2/lobe-channel-5db9-cht_x-8f1d7f8a',
};
const topicWorktree = {
  path: 'C:\\Users\\me\\.lobehub\\worktrees\\lobehub-1a2b3c4d\\lobehub-202610020308-quiet-hill',
};

describe('visibleRecentWorkingDirs', () => {
  it('hides worktrees under ~/.lobehub/worktrees and keeps other directories', () => {
    expect(visibleRecentWorkingDirs([channelWorktree, repo, topicWorktree])).toEqual([repo]);
  });

  it('keeps the selected directory listed even when it is such a worktree', () => {
    expect(
      visibleRecentWorkingDirs([channelWorktree, repo, topicWorktree], channelWorktree.path),
    ).toEqual([channelWorktree, repo]);
  });

  it('offers the source directory without the worktree an earlier topic left on it', () => {
    const path = '/Users/me/.lobehub/worktrees/repo-1a2b3c4d/202612212259-noble-otter';
    expect(
      visibleRecentWorkingDirs([
        {
          ...repo,
          git: { activeWorktree: path, autoCreated: true, isWorktree: true },
          sessionPath: path,
        },
      ]),
    ).toEqual([repo]);
  });

  it('keeps a worktree someone selected on the row', () => {
    const picked = { ...repo, git: { activeWorktree: '/Users/me/code/lobehub-wt' } };
    expect(visibleRecentWorkingDirs([picked])).toEqual([picked]);
  });
});
