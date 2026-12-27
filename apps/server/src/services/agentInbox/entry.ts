import { isExternalAgentType } from '@lobechat/heterogeneous-agents';

/** Where a queued run of a hosted External Agent keeps its prompt on the operation row. */
export const EXTERNAL_INBOX_METADATA_KEY = 'externalInbox';

export interface ExternalInboxEntry {
  /** The run answers a Channel message. */
  channel: boolean;
  prompt: string;
  queuedAt: string;
  /** `taken` once the agent has read it; the run stays open until its reply. */
  state: 'pending' | 'taken';
  takenAt?: string;
}

/**
 * Whether this agent row is a hosted External Agent: runs reach it through its inbox.
 */
export const isInboxAgent = (agent: { agencyConfig: unknown } | undefined) => {
  const provider = (agent?.agencyConfig as any)?.heterogeneousProvider;
  return !!provider && isExternalAgentType(provider.type) && provider.delivery === 'inbox';
};
