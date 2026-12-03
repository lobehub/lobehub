import type { LobeChatDatabase } from '@lobechat/database';
import pMap from 'p-map';

import { ChannelRepository } from '@/database/repositories/channel';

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
 * private.
 */
export const visibleDeliveryChannels = async (
  db: LobeChatDatabase,
  scope: DeliveryChannelScope,
  channelIds: string[],
): Promise<Map<string, DeliveryChannelSummary>> => {
  if (!channelIds.length) return new Map();
  const repository = new ChannelRepository(db, scope.userId, scope.workspaceId);
  const visible = await pMap(channelIds, (id) => repository.findAccess(id), { concurrency: 5 });
  return new Map(
    visible.flatMap((access) =>
      access && !access.channel.isDeleted
        ? [
            [
              access.channel.id,
              { projectId: access.channel.projectId, title: access.channel.title },
            ] as const,
          ]
        : [],
    ),
  );
};
