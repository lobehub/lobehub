import type { LobeChatDatabase } from '@lobechat/database';
import type { InboundWebhookDeliveredChannel } from '@lobechat/types';

export interface DeliveryChannelScope {
  userId: string;
  workspaceId?: string;
}

export interface DeliveryChannelSummary {
  isDirect?: boolean;
  projectId: string | null;
  title: string;
}

export interface WebhookDeliveryPostsQuery {
  agentId: string;
  operationIds: string[];
  webhookId: string;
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

/**
 * Channels (and Threads) where the given webhook operations actually posted messages, keyed by
 * `operationId`. Private Channels the caller is not a member of have their titles and thread info
 * redacted. The default records no Channel posts.
 */
export const listWebhookDeliveryPosts = async (
  _db: LobeChatDatabase,
  _scope: DeliveryChannelScope,
  _query: WebhookDeliveryPostsQuery,
): Promise<Map<string, InboundWebhookDeliveredChannel[]>> => new Map();
