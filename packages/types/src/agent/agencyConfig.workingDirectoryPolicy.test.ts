import { describe, expect, it } from 'vitest';

import {
  allowsAgentWorkingDirectory,
  getFixedAgentWorkingDirectory,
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
