import type { LobeChatDatabase } from '@lobechat/database';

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
