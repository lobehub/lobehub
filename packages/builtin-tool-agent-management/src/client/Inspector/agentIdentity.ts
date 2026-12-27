import { agentDisplayName } from '@lobechat/types';

export interface AgentIdentity {
  avatar?: string | null;
  backgroundColor?: string | null;
  name?: string | null;
  title?: string | null;
}

/**
 * Who a row is about: what the call itself returned, else what the store holds.
 * The label is the agent's name with its role as fallback, as in the sidebar.
 */
export const resolveAgentIdentity = (
  known: AgentIdentity | null | undefined,
  stored: AgentIdentity | null | undefined,
): (AgentIdentity & { label: string }) | undefined => {
  for (const identity of [known, stored]) {
    const label = agentDisplayName(identity);
    if (identity && label) return { ...identity, label };
  }
};
