import { describe, expect, it } from 'vitest';

import type { QuotaPool } from '@/store/agentQuota';

import { poolsForAgentType } from './agentPools';

const pool = (id: string, provider: string) =>
  ({ id, members: [], provider }) as unknown as QuotaPool;

describe('poolsForAgentType', () => {
  const pools = [pool('cc', 'claude-code'), pool('cx', 'codex')];

  it('keeps only pools of the agent type', () => {
    expect(poolsForAgentType(pools, 'claude-code')).toEqual({
      pools: [pools[0]],
      provider: 'claude-code',
    });
  });

  it('offers nothing to a type no pool can schedule', () => {
    expect(poolsForAgentType(pools, 'opencode')).toEqual({ pools: [] });
    expect(poolsForAgentType(pools, undefined)).toEqual({ pools: [] });
  });
});
