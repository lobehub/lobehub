import type { ReactNode } from 'react';

export interface HeteroAccountSwitchActionParams {
  agentId?: string;
  /** The heterogeneous agent type of the run that hit its limit, e.g. `claude-code`. */
  agentType?: string;
  /** Whether the run hit a usage limit it can be continued past; nothing is looked up otherwise. */
  enabled: boolean;
  /** Continue the conversation once the run has been switched to another account. */
  onSwitched: () => void;
  topicId?: string;
}

/**
 * The "continue on another account" action of a rate-limited run, offered where the deployment
 * can hand the run another account of the user's. Shown in place of the hand-off action. `null`
 * keeps the hand-off action. Nothing in the open-source build.
 */
export const useHeteroAccountSwitchAction = (_params: HeteroAccountSwitchActionParams): ReactNode =>
  null;
