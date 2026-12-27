import { isExternalAgentType } from '@lobechat/heterogeneous-agents';
import type { ChatTopicMetadata } from '@lobechat/types';

/** Where a queued run of a hosted External Agent keeps its prompt on the operation row. */
export const EXTERNAL_INBOX_METADATA_KEY = 'externalInbox';

export interface ExternalInboxEntry {
  /** The run answers a Channel message. */
  channel: boolean;
  /**
   * The run's own copy of its topic marker. The agent answers minutes later, and by
   * then `topic.metadata.runningOperation` may never have been written (a direct
   * @mention has no server-side parent) or belong to a later turn.
   */
  marker?: NonNullable<ChatTopicMetadata['runningOperation']>;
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
