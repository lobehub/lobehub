import { REALTIME_USER_TOPICS } from '@lobechat/const';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { NotificationModel } from '@/database/models/notification';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import {
  resolveNavigationCounts,
  resolveUnreadCount,
} from '@/server/services/notification/inboxCounts';
import { notifyUsers } from '@/server/services/user/notify';

/**
 * `notifications.id` is a Postgres `uuid` column and the list cursor is a row id,
 * so anything that is not a uuid is rejected here as BAD_REQUEST instead of
 * failing inside Postgres (`invalid input syntax for type uuid`) as a 500.
 */
const notificationIdSchema = z.guid();
/** Text filter for a `text` column: Postgres rejects NUL bytes in text, so refuse them up front. */
const categorySchema = z
  .string()
  .max(64)
  .refine((value) => !value.includes('\u0000'), 'category must not contain NUL characters');
/** The inbox marks one row at a time; the cap only keeps a single update bounded. */
const MAX_MARK_AS_READ_IDS = 100;

const notificationProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;

  return opts.next({
    ctx: {
      // Scope the inbox to the request context: workspace mode only sees that
      // workspace's notifications, personal mode only sees personal ones
      // (`workspace_id IS NULL`) — the two contexts never leak into each other.
      notificationModel: new NotificationModel(ctx.serverDB, ctx.userId, {
        workspaceId: ctx.workspaceId ?? null,
      }),
    },
  });
});
/**
 * Every inbox write tells the user's other tabs and devices to re-read their badge and inbox,
 * so a notification read on the phone clears the desktop bell without waiting for a poll.
 */
const notificationWriteProcedure = notificationProcedure
  .use(withScopedPermission('message:create'))
  .use(async (opts) => {
    const result = await opts.next();
    if (result.ok) await notifyUsers(REALTIME_USER_TOPICS.notifications, [opts.ctx.userId]);
    return result;
  });

export const notificationRouter = router({
  archive: notificationWriteProcedure
    .input(z.object({ id: notificationIdSchema }))
    .mutation(async ({ ctx, input }) => {
      return ctx.notificationModel.archive(input.id);
    }),

  archiveAll: notificationWriteProcedure.mutation(async ({ ctx }) => {
    return ctx.notificationModel.archiveAll();
  }),

  navigationCounts: notificationProcedure.query(async ({ ctx }) => {
    return resolveNavigationCounts(ctx);
  }),

  list: notificationProcedure
    .input(
      z.object({
        category: categorySchema.optional(),
        cursor: notificationIdSchema.optional(),
        isRead: z.boolean().optional(),
        limit: z.number().min(1).max(50).default(20),
        unreadOnly: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return ctx.notificationModel.list(input);
    }),

  markAllAsRead: notificationWriteProcedure.mutation(async ({ ctx }) => {
    return ctx.notificationModel.markAllAsRead();
  }),

  markAsRead: notificationWriteProcedure
    .input(z.object({ ids: z.array(notificationIdSchema).min(1).max(MAX_MARK_AS_READ_IDS) }))
    .mutation(async ({ ctx, input }) => {
      return ctx.notificationModel.markAsRead(input.ids);
    }),

  unreadCount: notificationProcedure.query(async ({ ctx }) => {
    return resolveUnreadCount(ctx);
  }),
});

export type NotificationRouter = typeof notificationRouter;
