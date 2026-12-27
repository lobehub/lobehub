import type { LobeChatDatabase } from '@lobechat/database';
import type { ChannelRunTopicSource } from '@lobechat/types';

export interface DescribeChannelRunsParams {
  db: LobeChatDatabase;
  topicIds: string[];
  /** Runs this viewer may not read are left out. */
  viewer: { userId: string; workspaceId: string | null };
}

/** Where and for whom each Channel run topic was asked, by topic id. The default knows none. */
export const describeChannelRuns = (
  _params: DescribeChannelRunsParams,
): Promise<Map<string, ChannelRunTopicSource>> => Promise.resolve(new Map());
