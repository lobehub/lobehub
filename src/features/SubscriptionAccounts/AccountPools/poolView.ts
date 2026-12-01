import type { AccountPoolAccountStatus, AccountPoolSkipReason } from '@lobechat/types';

import type { QuotaAccount, QuotaPool } from '@/store/agentQuota';

/** How a pool account stands for the next run, as its row labels it. */
export type PoolMemberState =
  | { kind: 'next' }
  | { kind: 'queued'; position: number }
  | { kind: 'skipped'; reason: AccountPoolSkipReason }
  /** The status read has not answered for this account yet. */
  | { kind: 'unknown' };

export const poolMemberState = (status?: AccountPoolAccountStatus): PoolMemberState => {
  if (!status) return { kind: 'unknown' };
  if (status.skipReason) return { kind: 'skipped', reason: status.skipReason };
  if (status.rank === 0) return { kind: 'next' };
  if (status.rank !== undefined) return { kind: 'queued', position: status.rank + 1 };
  return { kind: 'unknown' };
};

/**
 * Accounts an admin may add to `pool`: of its provider, not in it yet, and —
 * in a workspace — shared with the workspace (a private account would route
 * teammates onto a login they cannot see; the server refuses it too).
 */
export const addablePoolAccounts = (accounts: QuotaAccount[], pool: QuotaPool): QuotaAccount[] => {
  const inPool = new Set(pool.members.map((m) => m.accountId));
  return accounts.filter(
    (account) =>
      account.provider === pool.provider &&
      !inPool.has(account.id) &&
      (!pool.workspaceId ||
        (account.workspaceId === pool.workspaceId && account.visibility === 'public')),
  );
};

/** The account ids a pool filter keeps; `undefined` keeps every account. */
export const poolAccountIds = (
  pools: QuotaPool[] | undefined,
  poolId: string | undefined,
): Set<string> | undefined => {
  if (!poolId) return;
  const pool = pools?.find((p) => p.id === poolId);
  // A pool that has since been deleted filters nothing out.
  if (!pool) return;
  return new Set(pool.members.map((m) => m.accountId));
};

/** The next free priority: after every member, so a new account joins at the end. */
export const nextPoolPriority = (pool: QuotaPool): number =>
  pool.members.reduce((max, member) => Math.max(max, member.priority + 1), 0);

/**
 * The pool's account ids in priority order, as an admin drags them: lower
 * priority first, members sharing a priority in the order the list gave them.
 */
export const poolPriorityOrder = (pool: QuotaPool): string[] =>
  pool.members
    .map((member, index) => ({ index, member }))
    .sort((a, b) => a.member.priority - b.member.priority || a.index - b.index)
    .map(({ member }) => member.accountId);
