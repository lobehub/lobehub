import { describe, expect, it } from 'vitest';

import { applyPoolRunDevice, isPoolRouted } from './poolRouting';

const devicePooled = {
  boundDeviceId: 'stale',
  devicePoolId: 'dp',
  executionTarget: 'device' as const,
  heterogeneousProvider: { type: 'codex' as const },
};

describe('isPoolRouted', () => {
  it('routes an agent bound to a device pool or an account pool', () => {
    expect(isPoolRouted(devicePooled as any)).toBe(true);
    expect(
      isPoolRouted({ accountPoolId: 'a', heterogeneousProvider: { type: 'claude-code' } } as any),
    ).toBe(true);
  });

  it('keeps a single-device agent on its device', () => {
    expect(
      isPoolRouted({ boundDeviceId: 'x', heterogeneousProvider: { type: 'codex' } } as any),
    ).toBe(false);
    expect(isPoolRouted(undefined)).toBe(false);
  });
});

describe('applyPoolRunDevice', () => {
  it('drops the stale binding before the conversation has run anywhere', () => {
    expect(applyPoolRunDevice(devicePooled as any, undefined, undefined)?.boundDeviceId).toBe(
      undefined,
    );
  });

  it('names the device the conversation ran on, local when it is this desktop', () => {
    expect(applyPoolRunDevice(devicePooled as any, 'box-a', 'me')).toMatchObject({
      boundDeviceId: 'box-a',
      executionTarget: 'device',
    });
    expect(applyPoolRunDevice(devicePooled as any, 'me', 'me')).toMatchObject({
      boundDeviceId: 'me',
      executionTarget: 'local',
    });
  });

  it('leaves a single-device agent alone', () => {
    const single = { boundDeviceId: 'x', executionTarget: 'device' as const };
    expect(applyPoolRunDevice(single as any, 'box-a', undefined)).toBe(single);
  });
});
