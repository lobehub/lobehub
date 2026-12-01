import { describe, expect, it } from 'vitest';

import { isPoolRouted } from './poolRouting';

describe('isPoolRouted', () => {
  it('routes an agent bound to a device pool or an account pool', () => {
    expect(
      isPoolRouted({ devicePoolId: 'd', heterogeneousProvider: { type: 'codex' } } as any),
    ).toBe(true);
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
