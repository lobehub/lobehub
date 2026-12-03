import { describe, expect, it } from 'vitest';

import type { QuotaAccount, QuotaPool } from '@/store/agentQuota';

import {
  addablePoolAccounts,
  nextPoolPriority,
  poolAccountIds,
  poolMemberState,
  poolPriorityOrder,
} from './poolView';

const account = (id: string, extra: Partial<QuotaAccount> = {}) =>
  ({
    id,
    provider: 'claude-code',
    visibility: 'public',
    workspaceId: 'ws',
    ...extra,
  }) as QuotaAccount;

const pool = (members: { accountId: string; priority?: number }[], extra = {}) =>
  ({
    id: 'pool-1',
    members: members.map((m) => ({ paused: false, priority: 0, ...m })),
    provider: 'claude-code',
    workspaceId: 'ws',
    ...extra,
  }) as unknown as QuotaPool;

describe('poolMemberState', () => {
  it('labels the next, queued, skipped and not yet known accounts', () => {
    expect(poolMemberState(undefined)).toEqual({ kind: 'unknown' });
    expect(poolMemberState({ rank: 0 } as any)).toEqual({ kind: 'next' });
    expect(poolMemberState({ rank: 2 } as any)).toEqual({ kind: 'queued', position: 3 });
    expect(poolMemberState({ rank: 1, skipReason: 'offline' } as any)).toEqual({
      kind: 'skipped',
      reason: 'offline',
    });
    expect(poolMemberState({} as any)).toEqual({ kind: 'unknown' });
  });
});

describe('addablePoolAccounts', () => {
  it('offers shared accounts of the pool provider that are not in it yet', () => {
    const accounts = [
      account('in-pool'),
      account('shared'),
      account('private', { visibility: 'private' }),
      account('codex', { provider: 'codex' }),
      account('other-ws', { workspaceId: 'ws-2' }),
    ];

    expect(
      addablePoolAccounts(accounts, pool([{ accountId: 'in-pool' }])).map((a) => a.id),
    ).toEqual(['shared']);
  });

  it('offers every own account of the provider to a personal pool', () => {
    const accounts = [account('mine', { visibility: 'private', workspaceId: null })];

    expect(addablePoolAccounts(accounts, pool([], { workspaceId: null })).map((a) => a.id)).toEqual(
      ['mine'],
    );
  });
});

describe('poolAccountIds', () => {
  it('keeps only the members of the chosen pool', () => {
    const pools = [pool([{ accountId: 'a' }, { accountId: 'b' }])];

    expect(poolAccountIds(pools, 'pool-1')).toEqual(new Set(['a', 'b']));
    expect(poolAccountIds(pools, undefined)).toBeUndefined();
    // a deleted pool filters nothing out
    expect(poolAccountIds(pools, 'gone')).toBeUndefined();
  });
});

describe('nextPoolPriority', () => {
  it('places a new account after every member', () => {
    expect(nextPoolPriority(pool([]))).toBe(0);
    expect(
      nextPoolPriority(
        pool([
          { accountId: 'a', priority: 4 },
          { accountId: 'b', priority: 1 },
        ]),
      ),
    ).toBe(5);
  });
});

describe('poolPriorityOrder', () => {
  it('lists members by priority, keeping list order among equal priorities', () => {
    expect(
      poolPriorityOrder(
        pool([
          { accountId: 'd', priority: 4 },
          { accountId: 'a', priority: 0 },
          { accountId: 'c', priority: 1 },
          { accountId: 'b', priority: 0 },
        ]),
      ),
    ).toEqual(['a', 'b', 'c', 'd']);
  });
});
