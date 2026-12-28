import { describe, expect, it } from 'vitest';

import { resolveDeviceSelectionGap } from './deviceSelectionGap';

const amp = { heterogeneousProvider: { type: 'amp' as const } };
const base = {
  agencyConfig: amp,
  executionTarget: 'none' as const,
  providerType: 'amp',
  stagedDirectoryDeviceId: undefined,
};

describe('resolveDeviceSelectionGap', () => {
  it('asks a device-only agent without a device to pick one', () => {
    expect(resolveDeviceSelectionGap(base)).toBe('deviceOnly');
    expect(resolveDeviceSelectionGap({ ...base, executionTarget: 'device' })).toBeUndefined();
  });

  it('asks when only the desktop fallback is in place', () => {
    expect(resolveDeviceSelectionGap({ ...base, executionTarget: 'local' })).toBe('unselected');
  });

  it.each(['none', 'local'] as const)(
    'lets a conversation staged in a project directory send (target %s)',
    (executionTarget) => {
      expect(
        resolveDeviceSelectionGap({ ...base, executionTarget, stagedDirectoryDeviceId: 'dev-1' }),
      ).toBeUndefined();
    },
  );

  it('still asks when the agent is fixed to another device than the directory', () => {
    expect(
      resolveDeviceSelectionGap({
        ...base,
        agencyConfig: { ...amp, executionTargetSelectionPolicy: 'fixed' },
        stagedDirectoryDeviceId: 'dev-1',
      }),
    ).toBe('deviceOnly');
  });

  it('never asks a plain agent', () => {
    expect(resolveDeviceSelectionGap({ ...base, providerType: undefined })).toBeUndefined();
  });
});
