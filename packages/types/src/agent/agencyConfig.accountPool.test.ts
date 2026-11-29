import { describe, expect, it } from 'vitest';

import type { HeterogeneousProviderConfig } from './agencyConfig';
import { isAccountPoolRouted } from './agencyConfig';

describe('isAccountPoolRouted', () => {
  it('is true only for a Claude Code agent bound to a pool', () => {
    const claude = { type: 'claude-code' } as HeterogeneousProviderConfig;
    expect(isAccountPoolRouted({ accountPoolId: 'pool-1', heterogeneousProvider: claude })).toBe(
      true,
    );
    expect(isAccountPoolRouted({ accountPoolId: null, heterogeneousProvider: claude })).toBe(false);
    expect(
      isAccountPoolRouted({
        accountPoolId: 'pool-1',
        heterogeneousProvider: { type: 'codex' } as HeterogeneousProviderConfig,
      }),
    ).toBe(false);
    expect(isAccountPoolRouted(undefined)).toBe(false);
  });
});
