import type { MetaData } from '@lobechat/types';

import type { AgentTransferScope } from './useAgentTransferMenuItem';

export interface AgentScopeTransferActions {
  /** Opens "Copy to…" — duplicate the agent into another workspace / personal account. */
  copy: (() => void) | null;
  /** Opens "Move to…" — rehome the agent and its data into another scope. */
  move: (() => void) | null;
  /**
   * The viewer could move it if the agent were private: a workspace-shared
   * agent only moves at the primary owner's hand. Lets the page explain the
   * missing action instead of silently dropping it.
   */
  moveBlockedBySharing: boolean;
}

/**
 * Cross-scope "Move to…" / "Copy to…" for an agent, as plain actions for the
 * Permission page. Returns null when neither applies to the viewer.
 * Open-source default: unavailable.
 */
export const useAgentScopeTransferActions = (
  _agentId?: string,
  _agentMeta?: MetaData,
  _scope?: AgentTransferScope,
): AgentScopeTransferActions | null => null;
