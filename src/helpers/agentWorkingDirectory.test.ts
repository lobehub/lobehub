import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  resolveAgentWorkingDirectory,
  resolveAgentWorkingDirectoryConfig,
  resolveAgentWorkingDirectorySource,
  resolveTargetDeviceId,
} from './agentWorkingDirectory';

const cfg = (over: Partial<LobeAgentAgencyConfig> = {}): LobeAgentAgencyConfig => ({ ...over });

describe('resolveTargetDeviceId', () => {
  it('uses boundDeviceId when executionTarget is `device`', () => {
    expect(
      resolveTargetDeviceId(cfg({ boundDeviceId: 'dev-1', executionTarget: 'device' }), 'cur'),
    ).toBe('dev-1');
  });

  it('uses the current machine for non-device targets', () => {
    expect(resolveTargetDeviceId(cfg({ executionTarget: 'local' }), 'cur')).toBe('cur');
    expect(resolveTargetDeviceId(cfg({ executionTarget: 'sandbox' }), 'cur')).toBe('cur');
    expect(resolveTargetDeviceId(undefined, 'cur')).toBe('cur');
  });

  it('uses the synced local binding when no current machine id is available', () => {
    expect(
      resolveTargetDeviceId(cfg({ boundDeviceId: 'dev-1', executionTarget: 'local' }), undefined),
    ).toBe('dev-1');
  });

  it('does not use stale bindings for sandbox targets', () => {
    expect(
      resolveTargetDeviceId(cfg({ boundDeviceId: 'dev-1', executionTarget: 'sandbox' }), undefined),
    ).toBeUndefined();
  });

  it('returns undefined when device target has no boundDeviceId', () => {
    expect(resolveTargetDeviceId(cfg({ executionTarget: 'device' }), 'cur')).toBeUndefined();
  });

  it('uses only the shared binding when workspace coercion is preserved', () => {
    expect(
      resolveTargetDeviceId(
        cfg({ boundDeviceId: 'workspace-device', executionTarget: 'local' }),
        'member-device',
        { workspaceScoped: true },
      ),
    ).toBe('workspace-device');
    expect(
      resolveTargetDeviceId(cfg({ executionTarget: 'local' }), 'member-device', {
        workspaceScoped: true,
      }),
    ).toBe(undefined);
    expect(
      resolveTargetDeviceId(
        cfg({ boundDeviceId: 'stale-device', executionTarget: 'sandbox' }),
        'member-device',
        { workspaceScoped: true },
      ),
    ).toBeUndefined();
  });
});

describe('resolveAgentWorkingDirectory', () => {
  it('follows precedence: topic > agentChoice > legacy > deviceDefault > fallback', () => {
    const base = {
      agencyConfig: cfg({ executionTarget: 'local', workingDirByDevice: { cur: '/agent' } }),
      currentDeviceId: 'cur',
      deviceDefaultCwd: '/device-default',
      fallback: '/home',
      legacyAgentWorkingDirectory: '/legacy',
      topicWorkingDirectory: '/topic',
    };
    expect(resolveAgentWorkingDirectory(base)).toBe('/topic');
    expect(resolveAgentWorkingDirectory({ ...base, topicWorkingDirectory: undefined })).toBe(
      '/agent',
    );
    expect(
      resolveAgentWorkingDirectory({
        ...base,
        agencyConfig: cfg({ executionTarget: 'local' }),
        topicWorkingDirectory: undefined,
      }),
    ).toBe('/legacy');
    expect(
      resolveAgentWorkingDirectory({
        ...base,
        agencyConfig: cfg({ executionTarget: 'local' }),
        legacyAgentWorkingDirectory: undefined,
        topicWorkingDirectory: undefined,
      }),
    ).toBe('/device-default');
    expect(
      resolveAgentWorkingDirectory({
        currentDeviceId: 'cur',
        fallback: '/home',
      }),
    ).toBe('/home');
  });

  it('keys the per-device choice by the bound device when target is `device`', () => {
    const agencyConfig = cfg({
      boundDeviceId: 'dev-1',
      executionTarget: 'device',
      workingDirByDevice: { 'cur': '/local-choice', 'dev-1': '/remote-choice' },
    });
    // resolves the bound device's path, not the current machine's
    expect(resolveAgentWorkingDirectory({ agencyConfig, currentDeviceId: 'cur' })).toBe(
      '/remote-choice',
    );
  });

  it('keys a shared local fallback by its bound workspace device', () => {
    const agencyConfig = cfg({
      boundDeviceId: 'workspace-device',
      executionTarget: 'local',
      workingDirByDevice: {
        'member-device': '/member-project',
        'workspace-device': '/workspace-project',
      },
    });

    expect(
      resolveAgentWorkingDirectory({
        agencyConfig,
        currentDeviceId: 'member-device',
        workspaceScoped: true,
      }),
    ).toBe('/workspace-project');
  });

  it('does not leak member-local fallback paths into a workspace-scoped run', () => {
    const agencyConfig = cfg({
      boundDeviceId: 'workspace-device',
      executionTarget: 'local',
    });

    expect(
      resolveAgentWorkingDirectory({
        agencyConfig,
        currentDeviceId: 'member-device',
        deviceDefaultCwd: '/workspace-default',
        fallback: '/Users/member',
        legacyAgentWorkingDirectory: '/Users/member/project',
        workspaceScoped: true,
      }),
    ).toBe('/workspace-default');
    expect(
      resolveAgentWorkingDirectory({
        agencyConfig,
        currentDeviceId: 'member-device',
        fallback: '/Users/member',
        legacyAgentWorkingDirectory: '/Users/member/project',
        workspaceScoped: true,
      }),
    ).toBeUndefined();
  });

  it('does not carry this computer’s paths over to a run on another device', () => {
    // A desktop user whose agent now runs on a cloud machine: the legacy value
    // and the home fallback are paths of this Mac, not of the cloud machine.
    const agencyConfig = cfg({ boundDeviceId: 'cloud-machine', executionTarget: 'device' });
    const params = {
      agencyConfig,
      currentDeviceId: 'my-mac',
      fallback: '/Users/me',
      legacyAgentWorkingDirectory: '/Users/me/Desktop',
    };

    expect(resolveAgentWorkingDirectory(params)).toBeUndefined();
    // The target device's own default still applies.
    expect(resolveAgentWorkingDirectory({ ...params, deviceDefaultCwd: '/home/agent' })).toBe(
      '/home/agent',
    );
    // And the agent's own choice for that device wins over everything.
    expect(
      resolveAgentWorkingDirectory({
        ...params,
        agencyConfig: cfg({ ...agencyConfig, workingDirByDevice: { 'cloud-machine': '/work' } }),
      }),
    ).toBe('/work');
    // Running on this computer still uses its legacy value.
    expect(
      resolveAgentWorkingDirectory({ ...params, agencyConfig: cfg({ executionTarget: 'local' }) }),
    ).toBe('/Users/me/Desktop');
  });

  it('keeps this computer’s paths while its own device id is not known yet', () => {
    expect(
      resolveAgentWorkingDirectory({
        agencyConfig: cfg({ boundDeviceId: 'some-device', executionTarget: 'device' }),
        currentDeviceId: undefined,
        fallback: '/Users/me',
        legacyAgentWorkingDirectory: '/Users/me/Desktop',
      }),
    ).toBe('/Users/me/Desktop');
  });

  it('uses the active worktree from the per-device source entry as the effective cwd', () => {
    const agencyConfig = cfg({
      executionTarget: 'local',
      workingDirByDevice: {
        cur: {
          git: { activeWorktree: '/repo-fix', branch: 'fix', isWorktree: true },
          path: '/repo',
          repoType: 'git',
        },
      },
    });

    expect(resolveAgentWorkingDirectory({ agencyConfig, currentDeviceId: 'cur' })).toBe(
      '/repo-fix',
    );
  });

  it('ignores the per-device choice when the target device has no entry', () => {
    const agencyConfig = cfg({
      executionTarget: 'local',
      workingDirByDevice: { other: '/other-choice' },
    });
    expect(
      resolveAgentWorkingDirectory({
        agencyConfig,
        currentDeviceId: 'cur',
        deviceDefaultCwd: '/device-default',
      }),
    ).toBe('/device-default');
  });

  it('returns undefined when nothing is configured', () => {
    expect(resolveAgentWorkingDirectory({})).toBeUndefined();
  });
});

describe('resolveAgentWorkingDirectorySource', () => {
  it('resolves to the SOURCE repo path, ignoring the active worktree', () => {
    // A worktree switch records `activeWorktree` but the directory label must
    // keep showing the repo root (where hetero CLI sessions actually anchor).
    const agencyConfig = cfg({
      executionTarget: 'local',
      workingDirByDevice: {
        cur: {
          git: { activeWorktree: '/repo-fix', branch: 'fix', isWorktree: true },
          path: '/repo',
          repoType: 'git',
        },
      },
    });

    expect(resolveAgentWorkingDirectorySource({ agencyConfig, currentDeviceId: 'cur' })).toBe(
      '/repo',
    );
    // the effective resolver still yields the worktree — the two intentionally
    // diverge, and git status (not the directory label) is what consumes it.
    expect(resolveAgentWorkingDirectory({ agencyConfig, currentDeviceId: 'cur' })).toBe(
      '/repo-fix',
    );
  });

  it('resolves the topic-level config to its source path', () => {
    expect(
      resolveAgentWorkingDirectorySource({
        topicWorkingDirectory: '/topic-effective',
        topicWorkingDirectoryConfig: {
          git: { activeWorktree: '/repo-fix', isWorktree: true },
          path: '/repo',
        },
      }),
    ).toBe('/repo');
  });
});

describe('resolveAgentWorkingDirectoryConfig', () => {
  it('keeps the topic-level rich config as a single structured directory', () => {
    const topicWorkingDirectoryConfig = {
      git: { activeWorktree: '/repo-fix', branch: 'fix', isWorktree: true },
      path: '/repo',
      repoType: 'git' as const,
    };

    expect(
      resolveAgentWorkingDirectoryConfig({
        agencyConfig: cfg({ workingDirByDevice: { cur: '/agent' } }),
        currentDeviceId: 'cur',
        topicWorkingDirectory: '/repo-fix',
        topicWorkingDirectoryConfig,
      }),
    ).toEqual(topicWorkingDirectoryConfig);
  });

  it('returns the agent rich entry so new topics can snapshot it', () => {
    const agentChoice = {
      git: { activeWorktree: '/repo-fix', branch: 'fix', isWorktree: true },
      path: '/repo',
      repoType: 'git' as const,
    };
    const agencyConfig = cfg({
      executionTarget: 'local',
      workingDirByDevice: { cur: agentChoice },
    });

    expect(resolveAgentWorkingDirectoryConfig({ agencyConfig, currentDeviceId: 'cur' })).toEqual(
      agentChoice,
    );
  });

  it('does not hand the worktree of an earlier topic to a new one', () => {
    expect(
      resolveAgentWorkingDirectoryConfig({
        agencyConfig: cfg({
          executionTarget: 'local',
          workingDirByDevice: {
            cur: {
              git: {
                activeWorktree:
                  '/Users/me/.lobehub/worktrees/repo-1a2b3c4d/202612212259-noble-otter',
                autoCreated: true,
              },
              path: '/repo',
              repoType: 'git',
            },
          },
        }),
        currentDeviceId: 'cur',
      }),
    ).toEqual({ path: '/repo', repoType: 'git' });
  });
});
