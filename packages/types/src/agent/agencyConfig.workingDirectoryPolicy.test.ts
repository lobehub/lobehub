import { describe, expect, it } from 'vitest';

import { deriveWorktreePath, isCheckoutOfSource } from '../worktreePath';
import {
  allowsAgentWorkingDirectory,
  getFixedAgentWorkingDirectory,
  hasFixedWorkingDirectoryPolicy,
  isWorkingDirectorySelectionFixed,
  resolveAgentAgencyConfig,
} from './agencyConfig';

const fixedBoth = {
  boundDeviceId: 'mac',
  executionTarget: 'device' as const,
  executionTargetSelectionPolicy: 'fixed' as const,
  workingDirByDevice: { mac: { git: { activeWorktree: '/repo/.wt/a' }, path: '/repo' } },
  workingDirectorySelectionPolicy: 'fixed' as const,
};

describe('working-directory selection policy', () => {
  it('locks only while the device is fixed too', () => {
    expect(isWorkingDirectorySelectionFixed(fixedBoth)).toBe(true);
    expect(
      isWorkingDirectorySelectionFixed({ ...fixedBoth, executionTargetSelectionPolicy: 'member' }),
    ).toBe(false);
    expect(isWorkingDirectorySelectionFixed({ ...fixedBoth, executionTarget: 'sandbox' })).toBe(
      false,
    );
    expect(
      isWorkingDirectorySelectionFixed({ ...fixedBoth, workingDirectorySelectionPolicy: 'member' }),
    ).toBe(false);
  });

  it('reads the lock from a redacted summary without the device binding', () => {
    const { boundDeviceId: _id, workingDirByDevice: _dirs, ...summary } = fixedBoth;
    expect(hasFixedWorkingDirectoryPolicy(summary)).toBe(true);
    expect(isWorkingDirectorySelectionFixed(summary)).toBe(false);
  });

  it('holds the run to the source path on the fixed device', () => {
    expect(getFixedAgentWorkingDirectory(fixedBoth)).toBe('/repo');
    expect(allowsAgentWorkingDirectory(fixedBoth, { deviceId: 'mac', path: '/repo/' })).toBe(true);
    expect(allowsAgentWorkingDirectory(fixedBoth, { deviceId: 'mac', path: '/other' })).toBe(false);
    expect(allowsAgentWorkingDirectory(fixedBoth, { deviceId: 'pc', path: '/repo' })).toBe(false);
    expect(
      allowsAgentWorkingDirectory(
        { ...fixedBoth, workingDirectorySelectionPolicy: 'member' },
        { deviceId: 'pc', path: '/anything' },
      ),
    ).toBe(true);
  });

  it('lifts the directory lock for a manager but keeps it for members', () => {
    const context = { visibility: 'public' as const, workspaceId: 'ws' };
    expect(
      resolveAgentAgencyConfig(fixedBoth, undefined, { ...context, canManage: false })
        ?.workingDirectorySelectionPolicy,
    ).toBe('fixed');
    expect(
      resolveAgentAgencyConfig(fixedBoth, undefined, { ...context, canManage: true })
        ?.workingDirectorySelectionPolicy,
    ).toBeUndefined();
  });
});

describe('isCheckoutOfSource', () => {
  it('accepts the source, folders inside it and its own central worktrees', () => {
    expect(isCheckoutOfSource('/code/repo/', '/code/repo')).toBe(true);
    expect(isCheckoutOfSource('/code/repo/sub', '/code/repo')).toBe(true);
    expect(
      isCheckoutOfSource(deriveWorktreePath('/code/repo', 'x', { homeDir: '/h' }), '/code/repo'),
    ).toBe(true);
  });

  it('accepts the sibling layout used when the device reports no home', () => {
    const sibling = deriveWorktreePath('/code/repo', 'feat/x');
    expect(sibling).toBe('/code/repo-feat-x');
    expect(isCheckoutOfSource(sibling, '/code/repo')).toBe(true);
    expect(isCheckoutOfSource(`${sibling}/pkg`, '/code/repo')).toBe(true);
  });

  it('rejects other repos, escapes and other parents', () => {
    expect(isCheckoutOfSource('/code/other', '/code/repo')).toBe(false);
    expect(isCheckoutOfSource('/elsewhere/repo-feat-x', '/code/repo')).toBe(false);
    expect(isCheckoutOfSource('/code/repo-', '/code/repo')).toBe(false);
    expect(isCheckoutOfSource('/code/repo/../other', '/code/repo')).toBe(false);
    expect(
      isCheckoutOfSource(deriveWorktreePath('/code/other', 'x', { homeDir: '/h' }), '/code/repo'),
    ).toBe(false);
  });
});
