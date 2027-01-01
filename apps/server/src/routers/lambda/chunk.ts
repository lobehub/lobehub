import { hasApiKeyScope } from '@lobechat/const/apiKeyScope';
import { RequestTrigger, SemanticSearchSchema } from '@lobechat/types';
import { isTranscriptVideo } from '@lobechat/utils/isChunkingUnsupported';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { AsyncTaskModel } from '@/database/models/asyncTask';
import { ChunkModel } from '@/database/models/chunk';
import { DocumentModel } from '@/database/models/document';
import { EmbeddingModel } from '@/database/models/embedding';
import { FileModel } from '@/database/models/file';
import { MessageModel } from '@/database/models/message';
import { AgentSpaceRepository } from '@/database/repositories/agentSpace';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { ChunkService } from '@/server/services/chunk';
import { DocumentService } from '@/server/services/document';
import { KnowledgeBaseSearchService } from '@/server/services/knowledgeBase';
import { resolveFileEmbeddingModel } from '@/server/services/knowledgeBase/fileEmbeddingModel';
import { AsyncTaskStatus } from '@/types/asyncTask';

import {
  assertContentsNotInRestrictedKnowledgeBase,
  assertFileNotInRestrictedKnowledgeBase,
  getRestrictedKnowledgeBaseIds,
} from './_helpers/knowledgeBaseAccess';

const chunkProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      asyncTaskModel: new AsyncTaskModel(ctx.serverDB, ctx.userId, wsId),
      chunkModel: new ChunkModel(ctx.serverDB, ctx.userId, wsId),
      chunkService: new ChunkService(ctx.serverDB, ctx.userId, wsId),
      documentModel: new DocumentModel(ctx.serverDB, ctx.userId, wsId),
      documentService: new DocumentService(ctx.serverDB, ctx.userId, wsId),
      embeddingModel: new EmbeddingModel(ctx.serverDB, ctx.userId, wsId),
      fileModel: new FileModel(ctx.serverDB, ctx.userId, wsId),
      knowledgeBaseSearchService: new KnowledgeBaseSearchService(
        ctx.serverDB,
        ctx.userId,
        wsId,
        undefined,
        ctx.userId,
      ),
      messageModel: new MessageModel(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

const parseFileProcedure = chunkProcedure
  .use(requireWorkspaceRoleWhenScoped('member'))
  .use(withScopedPermission('knowledge_base:update'))
  .input(z.object({ id: z.string() }))
  .use(async ({ ctx, input, next }) => {
    const file = await ctx.fileModel.findById(input.id);
    const isVideo = isTranscriptVideo(file?.fileType);
    if (isVideo) {
      if (
        !hasApiKeyScope(ctx.apiKeyScopes, 'file:read') ||
        !hasApiKeyScope(ctx.apiKeyScopes, 'model:invoke')
      ) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Video indexing requires file:read and model:invoke.',
        });
      }
      await assertFileNotInRestrictedKnowledgeBase(ctx, input.id);
    }

    return next({ ctx: { isVideo, parseFile: file } });
  });

export const chunkRouter = router({
  createEmbeddingChunksTask: chunkProcedure
    .use(withScopedPermission('knowledge_base:update'))
    .input(
      z.object({
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const asyncTaskId = await ctx.chunkService.asyncEmbeddingFileChunks(input.id);

      return { id: asyncTaskId, success: true };
    }),

  createParseFileTask: parseFileProcedure
    .input(z.object({ skipExist: z.boolean().optional(), transcribeVideo: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.parseFile || (ctx.isVideo && !input.transcribeVideo))
        return { id: undefined, success: false };
      const asyncTaskId = await ctx.chunkService.enqueueFileParse(ctx.parseFile, {
        skipExist: input.skipExist,
        transcribeVideo: input.transcribeVideo,
      });

      return { id: asyncTaskId, success: true };
    }),

  getChunksByFileId: chunkProcedure
    .input(
      z.object({
        cursor: z.number().nullish(),
        id: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertFileNotInRestrictedKnowledgeBase(ctx, input.id);

      return {
        items: await ctx.chunkModel.findByFileId(input.id, input.cursor || 0),
        nextCursor: input.cursor ? input.cursor + 1 : 1,
      };
    }),

  getFileContents: chunkProcedure
    .input(
      z.object({
        // Accepts both file IDs (file_*) and document IDs (docs_*).
        // Name kept as `fileIds` for backward compatibility with existing callers.
        fileIds: z.array(z.string()),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.knowledgeBaseSearchService.getFileContents(input.fileIds);
    }),

  retryParseFileTask: parseFileProcedure.mutation(async ({ ctx }) => {
    const result = ctx.parseFile;
    if (!result) return;

    // A retry must not become an implicit way to start a paid transcription.
    if (ctx.isVideo) {
      if (!result.chunkTaskId) return;
      const previous = await ctx.asyncTaskModel.findById(result.chunkTaskId);
      if (previous?.status !== AsyncTaskStatus.Error) return;
    }

    const asyncTaskId = await ctx.chunkService.enqueueFileParse(result, {
      transcribeVideo: ctx.isVideo,
    });
    if (asyncTaskId && result.chunkTaskId) await ctx.asyncTaskModel.delete(result.chunkTaskId);

    return { id: asyncTaskId, success: true };
  }),

  semanticSearch: chunkProcedure
    .input(
      z.object({
        fileIds: z.array(z.string()).optional(),
        query: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.fileIds?.length) {
        await assertContentsNotInRestrictedKnowledgeBase(ctx, [...new Set(input.fileIds)]);
        const result = await ctx.knowledgeBaseSearchService.semanticSearchForChat({
          ...input,
          topK: 30,
        });
        if (result.rejections?.vector && !result.chunks.length) throw result.rejections.vector;
        return result.chunks;
      }
      const workspaceId = ctx.workspaceId ?? undefined;
      const { model, provider } = await resolveFileEmbeddingModel(
        ctx.serverDB,
        ctx.userId,
        workspaceId,
      );
      // Read user's provider config from database
      const agentRuntime = await initModelRuntimeFromDB(
        ctx.serverDB,
        ctx.userId,
        provider,
        workspaceId,
      );

      const embeddings = await agentRuntime.embeddings(
        {
          dimensions: 1024,
          input: input.query,
          model,
        },
        { metadata: { trigger: RequestTrigger.SemanticSearch }, user: ctx.userId },
      );

      return ctx.chunkModel.semanticSearch({
        embedding: embeddings![0],
        fileIds: input.fileIds,
        restrictedKnowledgeBaseIds: await getRestrictedKnowledgeBaseIds(ctx),
        query: input.query,
      });
    }),

  semanticSearchForChat: chunkProcedure
    .input(SemanticSearchSchema)
    .mutation(async ({ ctx, input: { agentId, ...input } }) => {
      if (agentId) {
        const ownId = await new AgentSpaceRepository(
          ctx.serverDB,
          ctx.userId,
          ctx.workspaceId ?? undefined,
        ).findId(agentId);
        input.knowledgeIds = [
          ...new Set([...(ownId ? [ownId] : []), ...(input.knowledgeIds ?? [])]),
        ];
        // Without a scope the search has nothing to cover; say so instead of "no results".
        if (input.knowledgeIds.length === 0 && !input.fileIds?.length)
          return {
            chunks: [],
            documents: [],
            errors: undefined,
            fileResults: [],
            searchedKnowledgeBaseIds: [],
            totalResults: 0,
          };
      }

      const result = await ctx.knowledgeBaseSearchService.semanticSearchForChat(input);

      // Backward compatibility: if BM25 was not attempted (no KB scope) AND
      // vector failed, surface the original TRPCError so existing chat flows
      // (which only use vector) get the same diagnostics they did before.
      const knowledgeIds = input.knowledgeIds ?? [];
      const vectorRejection = result.rejections?.vector as any | undefined;
      if (
        vectorRejection &&
        knowledgeIds.length === 0 &&
        result.documents.length === 0 &&
        result.chunks.length === 0
      ) {
        const errorType = vectorRejection?.errorType;
        if (errorType === 'InvalidProviderAPIKey') {
          throw new TRPCError({
            code: 'METHOD_NOT_SUPPORTED',
            message: vectorRejection.message || 'Invalid API key for embedding provider',
          });
        }
        if (errorType === 'ProviderBizError') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: vectorRejection.message || 'Provider service error',
          });
        }
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: vectorRejection?.message || errorType || 'Failed to perform semantic search',
        });
      }

      // TODO: need to rerank the chunks
      return {
        chunks: result.chunks,
        documents: result.documents,
        errors: result.errors,
        fileResults: result.fileResults,
        searchedKnowledgeBaseIds: agentId ? input.knowledgeIds : undefined,
        totalResults: result.totalResults,
      };
    }),
});
