import type { LobeChatDatabase } from '@lobechat/database';
import type { InboundWebhookDeliveryTargets } from '@lobechat/types';

export interface DeliveryChannelScope {
  userId: string;
  workspaceId?: string;
}

export interface DeliveryChannelSummary {
  projectId: string | null;
  title: string;
}

/**
 * The conversations among `channelIds` that `scope` can see, by id, for listing where a webhook
 * posts. One the caller is not a member of, or that was deleted, is left out, so its title stays
 * private. The default knows no conversations.
 */
export const visibleDeliveryChannels = async (
  _db: LobeChatDatabase,
  _scope: DeliveryChannelScope,
  _channelIds: string[],
): Promise<Map<string, DeliveryChannelSummary>> => new Map();

/** The caller's available delivery targets for this Agent. */
export const listAgentDeliveryTargets = async (
  _db: LobeChatDatabase,
  _scope: DeliveryChannelScope,
  _agentId: string,
): Promise<InboundWebhookDeliveryTargets> => ({
  available: false,
  channels: [],
  directChannel: null,
});
