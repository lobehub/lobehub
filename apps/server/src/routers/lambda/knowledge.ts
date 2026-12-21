import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AsyncTaskModel } from '@/database/models/asyncTask';
import { ChunkModel } from '@/database/models/chunk';
import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import { KnowledgeRepo } from '@/database/repositories/knowledge';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { FileService } from '@/server/services/file';
import { type FileListItem } from '@/types/files';
import { QueryFileListSchema } from '@/types/files';

import {
  assertKnowledgeBaseBrowsable,
  getRestrictedKnowledgeBaseIds,
} from './_helpers/knowledgeBaseAccess';
import { getKnowledgeItemStatusMap } from './file/procedures';

const knowledgeProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      asyncTaskModel: new AsyncTaskModel(ctx.serverDB, ctx.userId, wsId),
      chunkModel: new ChunkModel(ctx.serverDB, ctx.userId, wsId),
      documentModel: new DocumentModel(ctx.serverDB, ctx.userId, wsId),
      fileModel: new FileModel(ctx.serverDB, ctx.userId, wsId),
      fileService: new FileService(ctx.serverDB, ctx.userId, wsId),
      knowledgeRepo: new KnowledgeRepo(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

export const knowledgeRouter = router({
  /**
   * Report rows a library root cannot reach instead of quietly returning a tree
   * with a whole subtree missing — the shape of the 2026-12-13 incident, where
   * one self-parented folder hid 82 documents and read as "nothing imported".
   */
  getKnowledgeTreeHealth: knowledgeProcedure
    .input(z.object({ knowledgeBaseId: z.string() }))
    .query(async ({ ctx, input }) => {
      await assertKnowledgeBaseBrowsable(ctx, input.knowledgeBaseId);

      return ctx.knowledgeRepo.inspectDocumentTree(input.knowledgeBaseId);
    }),

  getKnowledgeItems: knowledgeProcedure.input(QueryFileListSchema).query(async ({ ctx, input }) => {
    const excludeKnowledgeBaseIds = input.knowledgeBaseId
      ? undefined
      : await getRestrictedKnowledgeBaseIds(ctx);
    if (input.knowledgeBaseId) await assertKnowledgeBaseBrowsable(ctx, input.knowledgeBaseId);

    const knowledgeItems = await ctx.knowledgeRepo.query({ ...input, excludeKnowledgeBaseIds });

    // Process files (add chunk info and async task status). Shares the file
    // router's status map: a parsed file is listed under its `docs_` id while its
    // chunks belong to the backing `file_` row (#18051).
    const fileItems = knowledgeItems.filter((item) => item.sourceType === 'file');
    const statusMap = await getKnowledgeItemStatusMap(ctx, fileItems);

    // Combine all items with their metadata
    const resultItems = [] as any[];
    for (const item of knowledgeItems) {
      if (item.sourceType === 'file') {
        const status = statusMap.get(item.id)!;

        resultItems.push({
          ...item,
          chunkCount: status.chunkCount,
          chunkingError: status.chunkingError,
          chunkingStatus: status.chunkingStatus,
          editorData: null,
          embeddingError: status.embeddingError,
          embeddingStatus: status.embeddingStatus,
          finishEmbedding: status.finishEmbedding,
          url: item.url ? await ctx.fileService.getFileAccessUrl(item) : undefined,
        } as FileListItem);
      } else {
        // Document item - no chunk processing needed, includes editorData
        const documentItem = {
          ...item,
          chunkCount: null,
          chunkingError: null,
          chunkingStatus: null,
          embeddingError: null,
          embeddingStatus: null,
          finishEmbedding: false,
        } as FileListItem;
        console.info('[API getKnowledgeItems] Processing document:', {
          editorDataPreview: item.editorData ? JSON.stringify(item.editorData).slice(0, 100) : null,
          hasEditorData: !!item.editorData,
          id: item.id,
          name: item.name,
        });
        resultItems.push(documentItem);
      }
    }

    return resultItems;
  }),
});

export type KnowledgeRouter = typeof knowledgeRouter;
