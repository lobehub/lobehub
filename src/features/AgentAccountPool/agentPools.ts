import { type AccountPoolProvider, accountPoolProviderOf } from '@lobechat/types';

import type { QuotaPool } from '@/store/agentQuota';

/**
 * The pools an agent may bind to: those holding accounts of its own type. A
 * Claude Code agent never sees a Codex pool, and a type no pool can schedule
 * gets none.
 */
export const poolsForAgentType = (
  pools: QuotaPool[] | undefined,
  heteroType: string | null | undefined,
): { pools: QuotaPool[]; provider?: AccountPoolProvider } => {
  const provider = accountPoolProviderOf(heteroType);
  if (!provider) return { pools: [] };
  return { pools: (pools ?? []).filter((pool) => pool.provider === provider), provider };
};
