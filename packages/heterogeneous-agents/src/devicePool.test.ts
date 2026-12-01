import { describe, expect, it } from 'vitest';

import { isDevicePoolRouted } from './devicePool';

describe('isDevicePoolRouted', () => {
  it('routes a local CLI agent bound to a pool', () => {
    for (const type of ['claude-code', 'codex'])
      expect(isDevicePoolRouted({ devicePoolId: 'pool', heterogeneousProvider: { type } })).toBe(
        true,
      );
  });

  it('keeps the device binding without a pool, a hetero type or for a remote agent', () => {
    expect(isDevicePoolRouted({ heterogeneousProvider: { type: 'codex' } })).toBe(false);
    expect(
      isDevicePoolRouted({ devicePoolId: null, heterogeneousProvider: { type: 'codex' } }),
    ).toBe(false);
    expect(isDevicePoolRouted({ devicePoolId: 'pool' })).toBe(false);
    expect(
      isDevicePoolRouted({ devicePoolId: 'pool', heterogeneousProvider: { type: 'openclaw' } }),
    ).toBe(false);
    expect(isDevicePoolRouted(undefined)).toBe(false);
  });
});
