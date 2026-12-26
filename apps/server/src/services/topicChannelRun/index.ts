import type { LobeChatDatabase } from '@lobechat/database';
import type { ChannelRunTopicSource } from '@lobechat/types';

import { describeChannelRuns } from '@/business/server/channel-topic/describeRuns';
import { CHANNEL_TOPIC_TRIGGER } from '@/database/utils/topicVisibility';

interface ListedTopic {
  channelRun?: ChannelRunTopicSource;
  historySummary?: unknown;
  id: string;
  metadata?: unknown;
  trigger?: string | null;
}

/**
 * Add to a topic page where and for whom each Channel run was asked, so the row can name its
 * Channel and requester. A guest's run is that person's conversation: its row says it exists,
 * without the summary and metadata of a conversation the viewer cannot open. The same goes for a
 * run nothing describes.
 */
export const withChannelRuns = async <T extends object>(
  items: T[],
  context: { db: LobeChatDatabase; userId: string; workspaceId?: string | null },
): Promise<T[]> => {
  const rows = items as (ListedTopic & T)[];
  const topicIds = rows.filter((r) => r.trigger === CHANNEL_TOPIC_TRIGGER).map((r) => r.id);
  if (topicIds.length === 0) return items;

  const runs = await describeChannelRuns({
    db: context.db,
    topicIds,
    viewer: { userId: context.userId, workspaceId: context.workspaceId ?? null },
  });

  return rows.map((row) => {
    if (row.trigger !== CHANNEL_TOPIC_TRIGGER) return row;
    const channelRun = runs.get(row.id);
    if (channelRun && !channelRun.forGuest) return { ...row, channelRun };
    return { ...row, channelRun, historySummary: null, metadata: null };
  });
};
