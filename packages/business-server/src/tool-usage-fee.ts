import type { AgentShareVisitorIds } from '@lobechat/types';

/** What a metered tool call pays for: one web search, or one crawled page. */
export type ToolUsageFeeType = 'webCrawl' | 'webSearch';

/** Who pays for a metered tool call and where it came from. */
export interface ToolUsageBillingContext {
  /** Set on a shared Agent's visitor run; projected ids only, never the visitor context. */
  agentShare?: AgentShareVisitorIds;
  /** Receives what the call charged, in USD, once it settles; the run records it as tool cost. */
  onCharged?: (amount: number) => void;
  operationId?: string;
  toolCallId?: string;
  topicId?: string;
  /** Request source (`chat`, `api`, `cron`, ...), as spend logs record it. */
  trigger?: string;
  userId: string;
  /** Bills the workspace instead of the user when set. */
  workspaceId?: string;
}

export interface HoldToolUsageFeeParams {
  /**
   * Every provider (search impl or crawler impl id) that may serve a unit of this call, so
   * the hold covers the most expensive one a fallback chain can reach.
   */
  candidates: string[];
  context: ToolUsageBillingContext;
  type: ToolUsageFeeType;
  /** Units the call may use: 1 for a search, the number of URLs for a crawl. */
  units: number;
}

/** Units one provider served. */
export interface ToolUsageFeeUsage {
  provider: string;
  units: number;
}

export interface ToolUsageFeeHold {
  /**
   * Charges the units that were served and gives back the rest of the hold. An empty list
   * (the call failed or found nothing) gives back the whole hold. Resolves to the amount
   * charged in USD (0 when nothing was); never throws.
   */
  settle: (usage: ToolUsageFeeUsage[]) => Promise<number>;
}

/**
 * Holds the fee of a metered tool call (a built-in web search or crawl) before it reaches an
 * upstream provider. The default never charges and returns no hold; a deployment that bills
 * these tools overrides it.
 *
 * A deployment refuses a call it cannot fund by throwing an `Error` whose message the
 * model can relay to the user; nothing is held and no provider is called.
 */
export const holdToolUsageFee = async (
  _params: HoldToolUsageFeeParams,
): Promise<ToolUsageFeeHold | undefined> => undefined;
