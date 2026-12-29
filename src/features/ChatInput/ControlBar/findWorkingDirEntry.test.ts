import type { WorkingDirEntry } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { findWorkingDirEntry } from './findWorkingDirEntry';

const SOURCE = '/Users/me/Projects/lobehub';
const WORKTREE = '/Users/me/Projects/lobehub-wt-easy-badger';

const withWorktree: WorkingDirEntry = {
  git: { activeWorktree: WORKTREE, branch: 'wt/easy-badger' },
  path: SOURCE,
  repoType: 'github',
} as WorkingDirEntry;

describe('findWorkingDirEntry', () => {
  it('finds the entry by its selected worktree', () => {
    expect(findWorkingDirEntry([withWorktree], WORKTREE)).toBe(withWorktree);
  });

  it('finds the entry by its source repo when a stale worktree is still selected', () => {
    expect(findWorkingDirEntry([withWorktree], SOURCE)?.repoType).toBe('github');
  });

  it('prefers the entry whose effective checkout is the path', () => {
    const plain = { path: WORKTREE, repoType: 'git' } as WorkingDirEntry;
    expect(findWorkingDirEntry([withWorktree, plain], WORKTREE)).toBe(withWorktree);
  });

  it('finds nothing for an unknown or empty path', () => {
    expect(findWorkingDirEntry([withWorktree], '/elsewhere')).toBeUndefined();
    expect(findWorkingDirEntry([withWorktree], undefined)).toBeUndefined();
  });
});
