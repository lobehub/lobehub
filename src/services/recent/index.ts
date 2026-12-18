import type { RecentItem } from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

class RecentService {
  getAll = (
    limit?: number,
    /** `sidebar`: chats and pages; `sidebarTopic`: the same chats without pages. */
    types?: RecentItem['type'][] | 'sidebar' | 'sidebarTopic',
    withTopicPreview?: boolean,
    mineOnly?: boolean,
    /** Drop topics owned by a private agent/group — the team tab's feed. */
    sharedOnly?: boolean,
  ): Promise<RecentItem[]> => {
    return lambdaClient.recent.getAll.query({
      limit,
      mineOnly,
      sharedOnly,
      types,
      withTopicPreview,
    });
  };
}

export const recentService = new RecentService();
