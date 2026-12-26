import type { ReactNode } from 'react';

export interface HeteroRateLimitUpgradeActionParams {
  /** The heterogeneous agent type of the run that hit its limit, e.g. `claude-code`. */
  agentType?: string;
  /** Whether the run hit a usage limit; nothing is looked up otherwise. */
  enabled: boolean;
  /** What the run reported when it was refused, to tell whose limit it hit. */
  message?: string;
}

/**
 * The "upgrade" action of a rate-limited run, offered where the deployment sells the allowance
 * the run used up and a larger one can be bought instead of waiting for the reset. Shown first
 * among the card's actions. Nothing in the open-source build.
 */
export const useHeteroRateLimitUpgradeAction = (
  _params: HeteroRateLimitUpgradeActionParams,
): ReactNode => null;
