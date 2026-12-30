import type { WorkingDirEntry, WorkspaceInitResult } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { preserveWorkspaceCache, upsertWorkingDir, WORKING_DIRS_MAX } from '../deviceWorkingDirs';

const workspace: WorkspaceInitResult = {
  instructions: [{ content: '# Rules', source: 'AGENTS.md' }],
  skills: [
    { description: 'spa', name: 'spa-routes', path: '/proj/.agents/skills/spa-routes/SKILL.md' },
  ],
};

describe('preserveWorkspaceCache', () => {
  it('re-attaches workspace + workspaceScannedAt by path onto stripped entries', () => {
    const incoming: WorkingDirEntry[] = [{ path: '/proj', repoType: 'git' }, { path: '/other' }];
    const stored: WorkingDirEntry[] = [
      { path: '/proj', repoType: 'git', workspace, workspaceScannedAt: 123 },
      { path: '/other' },
    ];

    expect(preserveWorkspaceCache(incoming, stored)).toEqual([
      { path: '/proj', repoType: 'git', workspace, workspaceScannedAt: 123 },
      { path: '/other' },
    ]);
  });

  it('preserves incoming git metadata while re-attaching the server cache', () => {
    const incoming: WorkingDirEntry[] = [
      {
        git: { activeWorktree: '/proj-fix', branch: 'fix', isWorktree: true },
        path: '/proj',
        repoType: 'git',
      },
    ];
    const stored: WorkingDirEntry[] = [{ path: '/proj', workspace, workspaceScannedAt: 123 }];

    expect(preserveWorkspaceCache(incoming, stored)).toEqual([
      {
        git: { activeWorktree: '/proj-fix', branch: 'fix', isWorktree: true },
        path: '/proj',
        repoType: 'git',
        workspace,
        workspaceScannedAt: 123,
      },
    ]);
  });

  it('drops the cache for a path no longer present (dir removed)', () => {
    const stored: WorkingDirEntry[] = [{ path: '/proj', workspace, workspaceScannedAt: 123 }];

    const result = preserveWorkspaceCache([{ path: '/other' }], stored);

    expect(result).toEqual([{ path: '/other' }]);
  });

  it('leaves brand-new paths without a cache', () => {
    const result = preserveWorkspaceCache([{ path: '/fresh' }], []);
    expect(result).toEqual([{ path: '/fresh' }]);
  });

  it('returns the incoming list unchanged when nothing is cached', () => {
    const incoming: WorkingDirEntry[] = [{ path: '/a' }, { path: '/b', repoType: 'github' }];
    expect(preserveWorkspaceCache(incoming, [{ path: '/a' }])).toEqual(incoming);
  });

  it('does not mutate the inputs', () => {
    const incoming: WorkingDirEntry[] = [{ path: '/proj' }];
    const stored: WorkingDirEntry[] = [{ path: '/proj', workspace, workspaceScannedAt: 1 }];
    const incomingSnapshot = structuredClone(incoming);

    preserveWorkspaceCache(incoming, stored);

    expect(incoming).toEqual(incomingSnapshot);
  });
});

describe('upsertWorkingDir', () => {
  it('evicts a ~/.lobehub/worktrees entry before an older repository when full', () => {
    const current: WorkingDirEntry[] = [
      ...Array.from({ length: WORKING_DIRS_MAX - 2 }, (_, i) => ({ path: `/repo${i}` })),
      { path: '/Users/me/.lobehub/worktrees/app-1a2b3c4d/lobe-channel-x' },
      { path: `/repo${WORKING_DIRS_MAX - 2}` },
    ];
    const result = upsertWorkingDir({ path: '/new' }, current);
    expect(result).toHaveLength(WORKING_DIRS_MAX);
    expect(result[0]).toEqual({ path: '/new' });
    expect(result.some(({ path }) => path.includes('.lobehub'))).toBe(false);
    expect(result.at(-1)).toEqual({ path: `/repo${WORKING_DIRS_MAX - 2}` });
  });
});
