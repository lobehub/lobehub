import { type SharedTopicData, type UIChatMessage } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { MessageModel } from '@/database/models/message';
import { TopicShareModel } from '@/database/models/topicShare';
import { publicProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';

import { sharedTopicText } from './_helpers/sharedTopicText';

export const shareRouter = router({
  getSharedTopicText: publicProcedure
    .use(serverDatabase)
    .input(z.object({ shareId: z.string().trim().min(1) }))
    .query(async ({ input, ctx }) => {
      const share = await TopicShareModel.findByShareIdWithAccessCheck(
        ctx.serverDB,
        input.shareId,
        ctx.userId ?? undefined,
      );
      const model = new MessageModel(ctx.serverDB, share.ownerId, share.workspaceId ?? undefined);
      const messages: UIChatMessage[] = [];
      let offset = 0;
      while (true) {
        const { items, total } = await model.queryTopicTranscript({
          limit: 1000,
          offset,
          topicId: share.topicId,
        });
        messages.push(
          ...items
            .filter((item) => !item.threadId)
            .map(
              (item) =>
                ({
                  ...item,
                  agentId: item.agentId ?? undefined,
                  content: item.content ?? '',
                  createdAt: item.createdAt.getTime(),
                  updatedAt: item.createdAt.getTime(),
                  parentId: item.parentId ?? undefined,
                  tools: item.tools ?? undefined,
                }) as UIChatMessage,
            ),
        );
        offset += items.length;
        if (offset >= total || items.length === 0) break;
      }

      return { text: sharedTopicText(messages), title: share.title };
    }),
  /**
   * Get shared topic metadata for public access
   * Uses shareId (not topicId) for access
   * Visibility check: owner can always access, others depend on visibility setting
   */
  getSharedTopic: publicProcedure
    .use(serverDatabase)
    .input(z.object({ shareId: z.string() }))
    .query(async ({ input, ctx }): Promise<SharedTopicData> => {
      const share = await TopicShareModel.findByShareIdWithAccessCheck(
        ctx.serverDB,
        input.shareId,
        ctx.userId ?? undefined,
      );

      // Increment page view count after visibility check passes
      await TopicShareModel.incrementPageViewCount(ctx.serverDB, input.shareId);

      return {
        agentId: share.agentId,
        agentMeta: share.agentId
          ? {
              avatar: share.agentAvatar,
              backgroundColor: share.agentBackgroundColor,
              marketIdentifier: share.agentMarketIdentifier,
              name: share.agentName,
              slug: share.agentSlug,
              title: share.agentTitle,
            }
          : undefined,
        groupId: share.groupId,
        groupMeta: share.groupId
          ? {
              avatar: share.groupAvatar,
              backgroundColor: share.groupBackgroundColor,
              createdAt: share.groupCreatedAt,
              members: share.groupMembers,
              title: share.groupTitle,
              updatedAt: share.groupUpdatedAt,
              userId: share.groupUserId,
            }
          : undefined,
        shareId: share.shareId,
        title: share.title,
        topicId: share.topicId,
        visibility: share.visibility as SharedTopicData['visibility'],
      };
    }),
});

export type ShareRouter = typeof shareRouter;
