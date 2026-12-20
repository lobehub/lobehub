/** One assistant turn of an external agent run, with the usage the agent reported for it. */
export interface HeteroTurnUsage {
  /**
   * The assistant message the usage belongs to. An agent may report a turn's usage more
   * than once, each report replacing the last (the counts are cumulative), so a deployment
   * that meters turns keys them by this id and keeps the latest.
   */
  messageId: string;
  model?: string;
  operationId: string;
  provider?: string;
  /** Whether the turn is a subagent's (Claude Code's Task tool) rather than the main agent's. */
  subagent: boolean;
  /** The turn's token usage as the adapter reports it (`ModelUsage`). */
  usage: unknown;
  userId: string;
  workspaceId?: string;
}

/**
 * Called after the server persists the usage of an external agent's turn, for runs whose
 * events reach the server (device and sandbox runs). The open-source build does nothing;
 * a deployment that meters these runs overrides this module through its own
 * `@/business/server/...` mapping. It runs after the ingest response, so a slow or failing
 * deployment never delays or fails the run's persistence.
 */
export const onHeteroTurnUsage = async (_turn: HeteroTurnUsage): Promise<void> => {};

/** Optional durable consumer for server-accepted device usage. Absence keeps
 * self-hosted runs free of bookkeeping for unused callbacks. */
export const deliverHeteroTurnUsage:
  | ((turn: HeteroTurnUsage, observation: { occurredAt: Date; sourceSeq: number }) => Promise<void>)
  | undefined = undefined;
