import type { MessageMetadata } from '../message';

export interface UsageRecordItem {
  createdAt: Date;
  /**
   * Provider-native subscription credits consumed (e.g. Qoder), when the run
   * bills in credits instead of tokens. Not USD.
   */
  credits?: number | null;
  /**
   * ID
   **/
  id: string;
  inputStartAt?: Date | null;
  /**
   * Meta information
   **/
  metadata?: MessageMetadata | null;
  /**
   * Model id
   */
  model: string;
  outputFinishAt?: Date | null;
  outputStartAt?: Date | null;
  /**
   * Provider id
   */
  provider: string;
  /**
   * Spend
   **/
  spend: number;
  /**
   * Usage details
   **/
  totalInputTokens?: number | null;
  totalOutputTokens?: number | null;
  totalTokens?: number | null;
  /**
   * Performance details
   **/
  tps?: number | null;
  ttft?: number | null;
  /**
   * Call types
   **/
  type: string;
  updatedAt: Date;
  userId: string;
}

export type UsageLog = {
  date: number;
  day: string;
  records: UsageRecordItem[];
  totalRequests: number;
  totalSpend: number;
  totalTokens: number;
};

/** Time granularity for the agent usage chart buckets. */
export type AgentUsageGranularity = 'day' | 'week';

/**
 * One bar in the agent usage trend chart. Cost components are reconciled to the
 * authoritative billed cost; token components are the raw reported counts.
 * Cached and uncached input are kept separate so the chart reflects their
 * different rates.
 */
export interface AgentUsageBucket {
  cachedInputCost: number;
  cachedInputTokens: number;
  cacheWriteCost: number;
  cacheWriteTokens: number;
  /** Bucket start timestamp (ms), for stable sorting. */
  date: number;
  inputCost: number;
  inputTokens: number;
  /** Display label, e.g. "5/25" (day) or week-start "5/25" (week). */
  label: string;
  outputCost: number;
  outputTokens: number;
  totalCost: number;
}

/**
 * How a request was paid for.
 * - `system`: charged to the platform (a LobeHub agent's own model call, or a
 *   heterogeneous agent's API-mode run relayed through the server). Amounts are
 *   real charges in USD.
 * - `subscription`: a heterogeneous agent talking to its vendor directly with the
 *   user's own subscription or key. Amounts are list-price estimates in USD.
 */
export type AgentUsageBilling = 'subscription' | 'system';

export interface AgentUsageModelRow {
  billing: AgentUsageBilling;
  cost: number;
  id: string;
  model: string;
  provider: string;
  requests: number;
  totalTokens: number;
  unpriced?: boolean;
}

/** Totals and trend of one billing source over the requested range. */
export interface AgentUsageSourceStats {
  buckets: AgentUsageBucket[];
  /** USD saved by cache reads; always 0 for heterogeneous `system` runs. */
  cacheSavings: number;
  /** USD: real charge for `system`, list-price estimate for `subscription`. */
  totalCost: number;
  totalRequests: number;
  totalTokens: number;
  /**
   * Requests with tokens whose amount is unknown: no list price (`subscription`)
   * or no recorded relay charge (`system`). They add 0 to `totalCost`.
   */
  unpricedRequests: number;
}

export interface AgentUsageStats {
  /**
   * @deprecated Every source combined. Kept only for desktop builds whose bundled
   * renderer predates `sources`; remove once those builds are no longer supported.
   */
  buckets: AgentUsageBucket[];
  byModel: AgentUsageModelRow[];
  /** Only sources with at least one request in range are present. */
  sources: Partial<Record<AgentUsageBilling, AgentUsageSourceStats>>;
  /** Token totals across every source; cost lives in `sources`. */
  summary: {
    cacheHitRate: number;
    cacheReadTokens: number;
    /** @deprecated Every source combined; see `buckets`. */
    cacheSavings: number;
    inputTokens: number;
    outputTokens: number;
    /** @deprecated Every source combined; see `buckets`. */
    totalCost: number;
    totalRequests: number;
    totalTokens: number;
  };
}

/** Tokens an agent's runs consumed on one day (`YYYY-MM-DD`, server date of the run's start). */
export interface AgentProfileStatsDay {
  date: string;
  tokens: number;
}

/**
 * The lifetime figures an agent's profile page shows. Counted over the agent's root
 * runs (`agent_operations` rows without a parent): a root run's tokens already roll
 * up the sub-runs it spawned, so counting children again would double them.
 */
export interface AgentProfileStats {
  /** Mean tokens of a delivered task whose usage was measured; `null` when none was. */
  avgTokens: number | null;
  /** Token totals per day over the last year; days without usage are left out. */
  daily: AgentProfileStatsDay[];
  /** Root runs that finished with `done`. */
  deliveredTasks: number;
  /**
   * Median wall-clock time of a delivered task, minus the time it sat waiting for a
   * person. The median keeps a few multi-hour runs from inflating the typical task
   * time. `null` when no delivered task has both timestamps.
   */
  medianDurationMs: number | null;
  /** Tokens of every root run, whatever it ended with. */
  totalTokens: number;
}

/**
 * Real platform charge of a server-default heterogeneous run, accumulated on
 * `agent_operations.metadata.serverDefaultRelayUsage` by the model relay, one
 * increment per relayed model call (same `usage.cost` the spend ledger records).
 */
export interface ServerDefaultRelayUsage {
  calls: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  source?: 'relay';
  totalTokens: number;
}
