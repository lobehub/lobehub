import { z } from 'zod';

import {
  ATTACHMENT_CATEGORIES,
  ATTACHMENT_CURSOR_PATTERN,
  type AttachmentListItem,
  FileAttachmentRepository,
} from '@/database/repositories/fileAttachments';
import { FileUsageRepository } from '@/database/repositories/fileUsage';
import { router } from '@/libs/trpc/lambda';

import { fileProcedure } from './procedures';

/** Most rows one page returns. */
export const MAX_ATTACHMENT_PAGE_SIZE = 100;

/**
 * 附件与生成: the caller's own files that belong to a chat, a Channel, a page,
 * an avatar or a generation instead of to their library.
 */
export const attachmentsRouter = router({
  /** One page of a tab, newest first; each row names its most recent place the caller can open. */
  listAttachments: fileProcedure
    .input(
      z.object({
        category: z.enum(ATTACHMENT_CATEGORIES).default('all'),
        cursor: z.string().regex(ATTACHMENT_CURSOR_PATTERN).optional(),
        limit: z.number().int().min(1).max(MAX_ATTACHMENT_PAGE_SIZE).default(30),
      }),
    )
    .query(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId ?? undefined;
      const page = await new FileAttachmentRepository(ctx.serverDB, ctx.userId, workspaceId).list(
        input,
      );
      const places = await new FileUsageRepository(
        ctx.serverDB,
        ctx.userId,
        workspaceId,
      ).latestVisibleUsages(page.items.map((item) => item.id));

      const items = await Promise.all(
        page.items.map(async (item): Promise<AttachmentListItem> => ({
          ...item,
          place: places[item.id] ?? null,
          url: await ctx.fileService.getFileAccessUrl({ id: item.id, url: item.url }),
        })),
      );
      return { items, nextCursor: page.nextCursor };
    }),

  /** How many files each tab holds and how much storage they take. */
  attachmentCounts: fileProcedure.query(({ ctx }) =>
    new FileAttachmentRepository(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined).counts(),
  ),
});
