import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';

import type { DeviceActivityOrder, WorkingDirConfig } from './device';
import {
  capWorkingDirs,
  deriveWorktreePath,
  getWorkingDirSessionPath,
  isCentralWorktreePath,
  sortDevicesByActivity,
  workingDirConfigSchema,
} from './device';

describe('sortDevicesByActivity', () => {
  const device = (
    over: Partial<DeviceActivityOrder> & { deviceId: string },
  ): DeviceActivityOrder => ({
    lastSeen: '2026-01-01T00:00:00.000Z',
    online: false,
    ...over,
  });

  /**
   * The regression this ordering exists for: the picker disables offline rows,
   * so an offline device sorted above an online one pushes the only *pickable*
   * machine out of a viewport that caps at a few rows. `lastSeenAt` is stamped
   * on register and never refreshed, so a box that reconnects on every boot
   * reports a fresher timestamp than one holding a month-long session — recency
   * must never be able to outrank liveness.
   */
  it('ranks an online device above an offline one that registered far more recently', () => {
    const sorted = sortDevicesByActivity([
      device({ deviceId: 'rebooted-vm', lastSeen: '2026-03-01T00:00:00.000Z' }),
      device({
        channels: [{ connectedAt: '2026-01-05T00:00:00.000Z' }],
        deviceId: 'long-lived',
        lastSeen: '2026-01-05T00:00:00.000Z',
        online: true,
      }),
    ]);

    expect(sorted.map((d) => d.deviceId)).toEqual(['long-lived', 'rebooted-vm']);
  });

  it('orders online devices by their newest live connection', () => {
    const sorted = sortDevicesByActivity([
      device({
        channels: [{ connectedAt: '2026-01-01T00:00:00.000Z' }],
        deviceId: 'stale',
        online: true,
      }),
      device({
        // Multiple live channels → the freshest one is the activity signal.
        channels: [
          { connectedAt: '2026-01-02T00:00:00.000Z' },
          { connectedAt: '2026-06-01T00:00:00.000Z' },
        ],
        deviceId: 'fresh',
        online: true,
      }),
    ]);

    expect(sorted.map((d) => d.deviceId)).toEqual(['fresh', 'stale']);
  });

  it('orders offline devices by lastSeen', () => {
    const sorted = sortDevicesByActivity([
      device({ deviceId: 'older', lastSeen: '2026-01-01T00:00:00.000Z' }),
      device({ deviceId: 'newer', lastSeen: '2026-05-01T00:00:00.000Z' }),
    ]);

    expect(sorted.map((d) => d.deviceId)).toEqual(['newer', 'older']);
  });

  /**
   * These lists poll. Without a total order, two rows sharing a timestamp may
   * swap places between refreshes — under the user's cursor, mid-click.
   */
  it('breaks timestamp ties by deviceId so repeated sorts are stable', () => {
    const tied = [device({ deviceId: 'c' }), device({ deviceId: 'a' }), device({ deviceId: 'b' })];

    expect(sortDevicesByActivity(tied).map((d) => d.deviceId)).toEqual(['a', 'b', 'c']);
    // Re-sorting an already-sorted list must not reshuffle it.
    expect(sortDevicesByActivity(sortDevicesByActivity(tied)).map((d) => d.deviceId)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  /**
   * `online: true` with no channels is reachable — the runtime derives `online`
   * as `!!live` and tolerates a gateway that omits `channels`. Such a row must
   * still sort above every offline device rather than crash or sink.
   */
  it('keeps an online device with no channels in the online partition', () => {
    const sorted = sortDevicesByActivity([
      device({ deviceId: 'offline-recent', lastSeen: '2026-09-01T00:00:00.000Z' }),
      device({ deviceId: 'online-legacy', lastSeen: '2026-01-01T00:00:00.000Z', online: true }),
    ]);

    expect(sorted.map((d) => d.deviceId)).toEqual(['online-legacy', 'offline-recent']);
  });

  it('does not mutate the input array', () => {
    const input = [
      device({ deviceId: 'b', online: true }),
      device({ deviceId: 'a', online: true }),
    ];
    sortDevicesByActivity(input);

    expect(input.map((d) => d.deviceId)).toEqual(['b', 'a']);
  });
});

describe('workingDirConfigSchema', () => {
  /**
   * `WorkingDirConfig` is declared twice — once as the interface everything is typed
   * against, once as the zod schema the TRPC routes validate through. Zod STRIPS what
   * it does not declare, so a field added to only the interface type-checks perfectly
   * and is then silently dropped on every write. This pins the two together, and fails
   * to compile the moment they drift.
   */
  it('stays structurally identical to the WorkingDirConfig interface', () => {
    expectTypeOf<z.infer<typeof workingDirConfigSchema>>().toEqualTypeOf<WorkingDirConfig>();
  });

  it('preserves GitHub PR metadata under git.github', () => {
    const value = {
      git: {
        activeWorktree: '/repo-fix',
        branch: 'fix/worktree',
        github: {
          extraPullRequestCount: 1,
          pullRequest: {
            ciStatus: 'pending',
            isDraft: false,
            mergeStateStatus: 'CLEAN',
            mergeable: 'MERGEABLE',
            mergedAt: null,
            number: 123,
            reviewDecision: 'APPROVED',
            state: 'OPEN',
            title: 'Improve worktree handling',
            url: 'https://github.com/lobehub/lobehub/pull/123',
          },
          pullRequestStatus: 'ok',
        },
        isWorktree: true,
      },
      path: '/repo',
      repoType: 'github',
    };

    expect(workingDirConfigSchema.parse(value)).toEqual(value);
  });

  // The remote ref is the whole point of recording git state that outlives this
  // machine — and zod STRIPS what it does not declare, so a field missing from the
  // schema is not just unvalidated, it never survives a write at all.
  it('preserves the upstream remote ref under git.upstream', () => {
    const value = {
      git: {
        branch: 'worktree-feat+claude-code-session-import',
        upstream: { branch: 'feat/hetero-session-import-ui', remote: 'origin' },
      },
      path: '/repo',
      repoType: 'github',
    };

    expect(workingDirConfigSchema.parse(value)).toEqual(value);
  });
});

describe('deriveWorktreePath', () => {
  const home = '/Users/me';
  const key = (sourcePath: string) =>
    deriveWorktreePath(sourcePath, 'b', { homeDir: home }).split(/[/\\]/).at(-2) as string;

  // The folder the worktree modal previews for a generated branch
  // (`lobehub/<timestamp>-<adjective>-<noun>`): the `/` folds to `-`, and the
  // checkout lands under the central root, keyed by repo name + path hash.
  it('folds a generated branch into the central worktree root', () => {
    expect(
      deriveWorktreePath('/code/lobehub', 'lobehub/202610020308-quiet-hill', { homeDir: home }),
    ).toBe(`/Users/me/.lobehub/worktrees/${key('/code/lobehub')}/lobehub-202610020308-quiet-hill`);
    expect(key('/code/lobehub')).toMatch(/^lobehub-[\da-f]{8}$/);
    // Trailing separators on either input don't change the result.
    expect(deriveWorktreePath('/code/lobehub/', 'feat/x', { homeDir: '/Users/me/' })).toBe(
      deriveWorktreePath('/code/lobehub', 'feat/x', { homeDir: home }),
    );
  });

  // The `lobehub/` namespace of a generated branch survives as the leaf's
  // `lobehub-` prefix; the parent folder is still the repo name + path hash.
  it('keeps the lobehub/ namespace as the lobehub- leaf prefix', () => {
    expect(
      deriveWorktreePath('/code/my-app', 'lobehub/202610020308-quiet-hill', { homeDir: home }),
    ).toBe(`/Users/me/.lobehub/worktrees/${key('/code/my-app')}/lobehub-202610020308-quiet-hill`);
    expect(key('/code/my-app')).toMatch(/^my-app-[\da-f]{8}$/);
  });

  it('keeps the source path separator on Windows', () => {
    const source = 'C:\\code\\lobehub';
    expect(
      deriveWorktreePath(source, 'lobehub/202610020308-quiet-hill', { homeDir: 'C:\\Users\\me' }),
    ).toBe(`C:\\Users\\me\\.lobehub\\worktrees\\${key(source)}\\lobehub-202610020308-quiet-hill`);
  });

  it('keeps same-named repos at different paths apart', () => {
    const a = deriveWorktreePath('/work/a/lobehub', 'feat/x', { homeDir: home });
    const b = deriveWorktreePath('/work/b/lobehub', 'feat/x', { homeDir: home });
    expect(a).not.toBe(b);
    expect(key('/work/a/lobehub')).toMatch(/^lobehub-/);
    expect(key('/work/b/lobehub')).toMatch(/^lobehub-/);
  });

  it('falls back to a fixed folder for an empty or fully folded branch', () => {
    const root = `/Users/me/.lobehub/worktrees/${key('/code/lobehub')}`;
    expect(deriveWorktreePath('/code/lobehub', '', { homeDir: home })).toBe(`${root}/worktree`);
    expect(deriveWorktreePath('/code/lobehub', '  / ~ ', { homeDir: home })).toBe(
      `${root}/worktree`,
    );
  });

  it('cannot climb out of the repo key folder', () => {
    const root = `/Users/me/.lobehub/worktrees/${key('/code/lobehub')}`;
    expect(deriveWorktreePath('/code/lobehub', '..', { homeDir: home })).toBe(`${root}/worktree`);
    expect(deriveWorktreePath('/code/lobehub', '../../etc', { homeDir: home })).toBe(`${root}/etc`);
  });

  // Without a known home (a device that does not report one) the previous
  // sibling layout is kept, so released devices still get an absolute path.
  it('falls back to a sibling folder without a home directory', () => {
    expect(deriveWorktreePath('/code/lobehub', 'lobehub/202610020308-quiet-hill')).toBe(
      '/code/lobehub-lobehub-202610020308-quiet-hill',
    );
    expect(deriveWorktreePath('C:\\code\\lobehub', 'lobehub/x', { homeDir: ' ' })).toBe(
      'C:\\code\\lobehub-lobehub-x',
    );
    expect(deriveWorktreePath('/code/lobehub', '')).toBe('/code/lobehub');
  });

  // The folder is named after the branch's own name: the
  // app's `lobehub/` namespace is dropped, every other name folds as before.
  describe('stripBranchPrefix', () => {
    const root = () => `/Users/me/.lobehub/worktrees/${key('/code/lobehub')}`;
    const opts = { homeDir: home, stripBranchPrefix: 'lobehub' };

    it('drops a leading namespace segment from the folder name', () => {
      expect(deriveWorktreePath('/code/lobehub', 'lobehub/202611170300-quiet-hill', opts)).toBe(
        `${root()}/202611170300-quiet-hill`,
      );
    });

    it('folds any other branch exactly as without the option', () => {
      expect(deriveWorktreePath('/code/lobehub', 'feat/foo', opts)).toBe(`${root()}/feat-foo`);
      expect(deriveWorktreePath('/code/lobehub', 'lobehubx/foo', opts)).toBe(
        `${root()}/lobehubx-foo`,
      );
      // A branch called exactly the namespace keeps its name.
      expect(deriveWorktreePath('/code/lobehub', 'lobehub', opts)).toBe(`${root()}/lobehub`);
    });

    it('keeps the repo key folder and the traversal guard', () => {
      expect(deriveWorktreePath('/code/lobehub', 'lobehub/../..', opts)).toBe(`${root()}/worktree`);
    });

    it('leaves the result unchanged when not asked to strip', () => {
      expect(deriveWorktreePath('/code/lobehub', 'lobehub/x', { homeDir: home })).toBe(
        `${root()}/lobehub-x`,
      );
    });
  });
});

describe('getWorkingDirSessionPath', () => {
  const worktree = '/Users/me/.lobehub/worktrees/lobehub-0000beef/quiet-hill';

  it('starts in the source repo for a worktree picked mid-conversation', () => {
    expect(
      getWorkingDirSessionPath({ git: { activeWorktree: worktree }, path: '/code/lobehub' }),
    ).toBe('/code/lobehub');
  });

  it('starts in the worktree a topic was born in, even after it moved on', () => {
    const born: WorkingDirConfig = {
      git: { activeWorktree: worktree, autoCreated: true },
      path: '/code/lobehub',
      sessionPath: worktree,
    };
    expect(getWorkingDirSessionPath(born)).toBe(worktree);
    // An agent forked another worktree later: the marker went, the session stays.
    expect(getWorkingDirSessionPath({ ...born, git: { activeWorktree: '/wt/other' } })).toBe(
      worktree,
    );
  });

  it('keeps bare and empty entries as they are', () => {
    expect(getWorkingDirSessionPath('/code/lobehub')).toBe('/code/lobehub');
    expect(getWorkingDirSessionPath(undefined)).toBeUndefined();
    // The ownership marker alone does not move the session.
    expect(getWorkingDirSessionPath({ git: { autoCreated: true }, path: '/code/a' })).toBe(
      '/code/a',
    );
  });

  it('keeps the auto-created marker and session path through the config schema', () => {
    const value = {
      git: {
        activeWorktree: worktree,
        autoCreated: true,
        autoCreatedAt: '2026-11-17T00:00:00.000Z',
      },
      path: '/code/lobehub',
      sessionPath: worktree,
    };
    expect(workingDirConfigSchema.parse(value)).toEqual(value);
  });
});

describe('isCentralWorktreePath', () => {
  it('matches a folder deriveWorktreePath puts under the central root', () => {
    expect(
      isCentralWorktreePath(
        deriveWorktreePath('/code/lobehub', 'feat/x', { homeDir: '/Users/me' }),
      ),
    ).toBe(true);
    expect(
      isCentralWorktreePath(
        deriveWorktreePath('C:\\code\\lobehub', 'feat/x', { homeDir: 'C:\\Users\\me' }),
      ),
    ).toBe(true);
    expect(
      isCentralWorktreePath(
        '/Users/me/.lobehub/worktrees/lobot-mobile-380e93a2/lobe-channel-5db9-cht_x/ios',
      ),
    ).toBe(true);
  });

  it('leaves the root itself, a repo key folder and ordinary directories alone', () => {
    expect(isCentralWorktreePath(undefined)).toBe(false);
    expect(isCentralWorktreePath('')).toBe(false);
    expect(isCentralWorktreePath('/Users/me/.lobehub/worktrees')).toBe(false);
    expect(isCentralWorktreePath('/Users/me/.lobehub/worktrees/lobehub-1a2b3c4d')).toBe(false);
    expect(isCentralWorktreePath('/Users/me/code/lobehub')).toBe(false);
    expect(isCentralWorktreePath('/Users/me/code/worktrees/lobehub/feat-x')).toBe(false);
    expect(deriveWorktreePath('/code/lobehub', 'feat/x')).toBe('/code/lobehub-feat-x');
    expect(isCentralWorktreePath(deriveWorktreePath('/code/lobehub', 'feat/x'))).toBe(false);
  });

  // Matched by segments, not anchored to a home directory a remote device may not report.
  it('matches the .lobehub/worktrees shape at any depth', () => {
    expect(isCentralWorktreePath('/work/acme/.lobehub/worktrees/foo/bar')).toBe(true);
  });
});

describe('capWorkingDirs', () => {
  const wt = (name: string) => ({ path: `/Users/me/.lobehub/worktrees/app-1a2b3c4d/${name}` });

  it('returns the list unchanged when within the cap', () => {
    const list = [{ path: '/a' }, wt('x')];
    expect(capWorkingDirs(list, 2)).toEqual(list);
  });

  it('drops the oldest worktrees first, then cuts the tail', () => {
    expect(capWorkingDirs([{ path: '/a' }, wt('x'), { path: '/b' }, wt('y')], 2)).toEqual([
      { path: '/a' },
      { path: '/b' },
    ]);
    expect(capWorkingDirs([{ path: '/a' }, wt('x'), { path: '/b' }, wt('y')], 3)).toEqual([
      { path: '/a' },
      wt('x'),
      { path: '/b' },
    ]);
    expect(capWorkingDirs([{ path: '/a' }, { path: '/b' }, { path: '/c' }], 2)).toEqual([
      { path: '/a' },
      { path: '/b' },
    ]);
  });

  it('keeps worktrees in the most recent half and cuts the tail instead', () => {
    expect(
      capWorkingDirs([wt('new'), wt('old'), { path: '/a' }, { path: '/b' }, { path: '/c' }], 4),
    ).toEqual([wt('new'), wt('old'), { path: '/a' }, { path: '/b' }]);
    // A full list with a just-used worktree near the head: it keeps its slot
    // (and its file-access approval); the oldest repository is cut.
    const repos = Array.from({ length: 18 }, (_, i) => ({ path: `/repo${i}` }));
    const result = capWorkingDirs([{ path: '/new' }, wt('thread-a'), ...repos], 19);
    expect(result).toHaveLength(19);
    expect(result[1]).toEqual(wt('thread-a'));
    expect(result.at(-1)).toEqual({ path: '/repo16' });
  });
});
