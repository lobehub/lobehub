import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { serverDBEnv } from '@/config/db';
import { OrphanedStorageRepository } from '@/database/repositories/orphanedStorage';
import { router } from '@/libs/trpc/lambda';

import { fileProcedure } from './procedures';

/**
 * A file younger than this may still be on its way to the message, document or
 * generation that will reference it, so it is never offered as unlinked.
 */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** Most files one request deletes; the list never shows more per category. */
const MAX_DELETE_IDS = 1000;

const ownerOf = (ctx: { userId: string; workspaceId?: string | null }) => ({
  userId: ctx.userId,
  workspaceId: ctx.workspaceId ?? undefined,
});

/**
 * The caller's own unlinked files: uploads whose owner (a generation, agent
 * document, agent share or tool call) is gone, so no other surface shows or
 * deletes them, yet they still count toward storage usage (#23571).
 */
export const orphansRouter = router({
  listOrphanedFiles: fileProcedure.query(async ({ ctx }) => {
    const repository = new OrphanedStorageRepository(ctx.serverDB);
    const { items, summary, truncated } = await repository.listOwned(ownerOf(ctx), {
      createdBefore: new Date(Date.now() - ORPHAN_MIN_AGE_MS),
    });

    return {
      items: await Promise.all(
        items.map(async (item) => ({
          category: item.category,
          createdAt: item.createdAt,
          fileType: item.fileType,
          id: item.id,
          name: item.name,
          size: item.size,
          url: await ctx.fileService.getFileAccessUrl(item),
        })),
      ),
      summary,
      truncated,
    };
  }),

  removeOrphanedFiles: fileProcedure
    .use(withScopedPermission('file:delete'))
    .input(z.object({ ids: z.array(z.string()).min(1).max(MAX_DELETE_IDS) }))
    .mutation(async ({ ctx, input }) => {
      const repository = new OrphanedStorageRepository(ctx.serverDB);
      const { deleted, released } = await repository.deleteOwned(ownerOf(ctx), input.ids, {
        createdBefore: new Date(Date.now() - ORPHAN_MIN_AGE_MS),
        removeGlobalFile: serverDBEnv.REMOVE_GLOBAL_FILE ?? true,
      });

      // Rows are gone once the transactions commit; objects go after, as `removeFiles` does.
      if (released.length > 0) {
        await ctx.fileService.deleteFiles(released.map((file) => file.url!).filter(Boolean));
      }

      return {
        bytes: deleted.reduce((total, file) => total + file.size, 0),
        count: deleted.length,
      };
    }),
});
