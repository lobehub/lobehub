import { describe, expect, it } from 'vitest';

import {
  resolveAgencyConfig,
  resolveAgentAgencyConfig,
  resolveSubscriptionMode,
} from './agencyConfig';

describe('subscription mode', () => {
  it('derives the mode of an agent saved before it existed from its pool binding', () => {
    expect(resolveSubscriptionMode({ accountPoolId: 'pool-1' })).toBe('pool');
    expect(resolveSubscriptionMode({ accountPoolId: null })).toBe('device');
    expect(resolveSubscriptionMode(undefined)).toBe('device');
  });

  it('keeps the pool binding while the mode is device', () => {
    const config = { accountPoolId: 'pool-1', subscriptionMode: 'device' as const };
    expect(resolveSubscriptionMode(config)).toBe('device');
    expect(resolveAgencyConfig(config, undefined)?.accountPoolId).toBe('pool-1');
  });

  it("lets a member's override change only their own mode, not the shared default", () => {
    const shared = { accountPoolId: 'pool-1', subscriptionMode: 'pool' as const };
    const merged = resolveAgentAgencyConfig(
      shared,
      { subscriptionMode: 'device' },
      { canManage: false, visibility: 'public', workspaceId: 'ws' },
    );
    expect(merged?.subscriptionMode).toBe('device');
    expect(merged?.accountPoolId).toBe('pool-1');
    expect(shared.subscriptionMode).toBe('pool');
  });

  it('applies a member override that only swaps the pool', () => {
    const merged = resolveAgencyConfig(
      { accountPoolId: 'pool-1', subscriptionMode: 'pool' },
      { accountPoolId: 'pool-2' },
    );
    expect(merged).toMatchObject({ accountPoolId: 'pool-2', subscriptionMode: 'pool' });
  });
});
