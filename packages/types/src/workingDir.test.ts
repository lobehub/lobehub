import { describe, expect, it } from 'vitest';

import { dropTopicWorktree } from './workingDir';

const topicWorktree = '/Users/me/.lobehub/worktrees/repo-1a2b3c4d/202612212259-noble-otter';
const topicWorktreeConfig = {
  git: {
    activeWorktree: topicWorktree,
    autoCreated: true,
    branch: 'lobehub/202612212259-noble-otter',
    isWorktree: true,
  },
  path: '/repo',
  repoType: 'git' as const,
  sessionPath: topicWorktree,
};

describe('dropTopicWorktree', () => {
  it('leaves only the source directory of a worktree the app created', () => {
    expect(dropTopicWorktree(topicWorktreeConfig)).toEqual({ path: '/repo', repoType: 'git' });
  });

  it('recognizes one by its session path after the topic moved to another worktree', () => {
    expect(
      dropTopicWorktree({
        git: { activeWorktree: '/repo/.worktrees/b' },
        path: '/repo',
        sessionPath: topicWorktree,
      }),
    ).toEqual({ path: '/repo' });
  });

  it('keeps a worktree a person selected and a plain branch snapshot', () => {
    const picked = { git: { activeWorktree: '/repo-wt', branch: 'feat/x' }, path: '/repo' };
    const plain = { git: { branch: 'main' }, path: '/repo' };
    expect(dropTopicWorktree(picked)).toBe(picked);
    expect(dropTopicWorktree(plain)).toBe(plain);
  });
});
