import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { businessFileTransferStorageCheck } from '@/business/server/lambda-routers/file';
import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { serverDBEnv } from '@/config/db';
import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';
import { ResourcePermissionModel } from '@/database/models/resourcePermission';
import { AgentSpaceRepository } from '@/database/repositories/agentSpace';
import { KnowledgeRepo } from '@/database/repositories/knowledge';
import { DEDICATED_KNOWLEDGE_BASE_TYPES, DEFAULT_RESOURCE_ACCESS_LEVELS } from '@/database/schemas';
import { AGENT_SPACE_TYPE } from '@/database/utils/agentSpaceOwnership';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';
import { openAgentSpace } from '@/server/services/agentSpace';
import { assertPersonalDocumentTransferWithinCountLimit } from '@/server/services/document/writeLimit';
import { FileService } from '@/server/services/file';
import {
  getWorkspaceScopedPermissionMatches,
  hasWorkspaceScopedPermission,
} from '@/server/services/workspacePermission';
import { createResourceContentPreview } from '@/server/utils/resourceContentPreview';
import type { AgentKnowledgeSpaceItem, KnowledgeBaseItem } from '@/types/knowledgeBase';
import { TransferErrorCode } from '@/types/transferError';

import {
  assertWorkspaceRowManageable,
  isWorkspaceNonOwner,
} from './_helpers/assertWorkspaceRowManageable';
import {
  assertKnowledgeBaseBrowsable,
  assertKnowledgeItemsAccessible,
  filterRestrictedKnowledgeBases,
  getUseLevelKnowledgeBaseIds,
} from './_helpers/knowledgeBaseAccess';

/**
 * Presentation metadata only. Deliberately NOT `insertKnowledgeBasesSchema.partial()`:
 * that carries `id`, `userId`, `workspaceId` and `visibility`, and a shared
 * knowledge base is now editable by any member holding `edit` access rather than
 * only by its creator. Without this narrowing such a member could reassign the
 * row, move it to another workspace, or take it private — bypassing the
 * creator-only transfer and publish/make-private procedures and putting the
 * library out of its own creator's reach. Mirrors the OpenAPI
 * `UpdateKnowledgeBaseSchema` surface.
 */
const updatableKnowledgeBaseFields = z.object({
  avatar: z.string().nullish(),
  /** Cover image (preset key or uploaded URL); `null` restores the generated default. */
  cover: z.string().nullish(),
  description: z.string().nullish(),
  name: z.string().optional(),
});

/**
 * The cover lives in the `settings` jsonb next to other library settings, so an
 * edit merges into the stored object instead of replacing it.
 */
export const mergeKnowledgeBaseCover = (
  settings: unknown,
  cover: string | null | undefined,
): Record<string, unknown> => {
  const { cover: _previous, ...rest } = (settings as Record<string, unknown> | null) ?? {};
  return cover ? { ...rest, cover } : rest;
};

const knowledgeBaseProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      documentModel: new DocumentModel(ctx.serverDB, ctx.userId, wsId),
      fileModel: new FileModel(ctx.serverDB, ctx.userId, wsId),
      knowledgeBaseModel: new KnowledgeBaseModel(ctx.serverDB, ctx.userId, wsId),
      knowledgeRepo: new KnowledgeRepo(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

/** A dedicated space follows its agent or project; it is never removed or moved on its own. */
const assertNotDedicatedKnowledgeBase = (knowledgeBase: { type: string | null }) => {
  if ((DEDICATED_KNOWLEDGE_BASE_TYPES as readonly (string | null)[]).includes(knowledgeBase.type)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'This knowledge base belongs to an agent or project',
    });
  }
};

export const knowledgeBaseRouter = router({
  addFilesToKnowledgeBase: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:update'))
    .input(z.object({ ids: z.array(z.string()), knowledgeBaseId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const kb = await ctx.knowledgeBaseModel.findById(input.knowledgeBaseId);
      if (!kb) throw new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge base not found' });
      await assertKnowledgeBaseBrowsable(ctx, input.knowledgeBaseId, {
        userId: kb.userId,
        visibility: kb.visibility ?? null,
        workspaceId: kb.workspaceId ?? null,
      });
      // A library is a directory of references, not a container that makes its
      // contents uniform: who can see a row is decided by the row's own
      // `visibility`, which is what every listing already filters on. This
      // entry used to additionally demand `item.visibility === kb.visibility`,
      // which blocked the ordinary "file the draft now, share it when it's
      // ready" move while doing nothing to stop the same state being reached by
      // adding first and flipping visibility afterwards.
      await assertKnowledgeItemsAccessible(ctx, input.ids);

      try {
        return await ctx.knowledgeBaseModel.addFilesToKnowledgeBase(
          input.knowledgeBaseId,
          input.ids,
        );
      } catch (e: any) {
        // Check for PostgreSQL unique constraint violation (code 23505)
        const pgErrorCode = e?.cause?.cause?.code || e?.cause?.code || e?.code;
        if (pgErrorCode === '23505') {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'FILE_ALREADY_IN_KNOWLEDGE_BASE',
          });
        }
        throw e;
      }
    }),

  reorderKnowledgeItems: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:update'))
    .input(
      z.object({
        knowledgeBaseId: z.string(),
        dragIds: z.array(z.string()).min(1).max(10_000),
        targetId: z.string(),
        position: z.enum(['before', 'after']),
        parentId: z.string().nullable(),
        sorter: z.enum(['custom', 'name', 'createdAt', 'size', 'updatedAt']).optional(),
        sortType: z.enum(['desc', 'asc']).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const kb = await ctx.knowledgeBaseModel.findById(input.knowledgeBaseId);
      if (!kb) throw new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge base not found' });
      await assertKnowledgeBaseBrowsable(ctx, input.knowledgeBaseId, {
        userId: kb.userId,
        visibility: kb.visibility ?? null,
        workspaceId: kb.workspaceId ?? null,
      });
      await assertKnowledgeItemsAccessible(ctx, [...input.dragIds, input.targetId]);
      return ctx.knowledgeRepo.reorderItems(input);
    }),

  /**
   * Re-root the rows `getKnowledgeTreeHealth` reports, so a library broken by a
   * bad parent link comes back in one call instead of one `lh kb move` per row.
   */
  repairKnowledgeTree: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:update'))
    .input(z.object({ knowledgeBaseId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const kb = await ctx.knowledgeBaseModel.findById(input.knowledgeBaseId);
      if (!kb) throw new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge base not found' });
      await assertKnowledgeBaseBrowsable(ctx, input.knowledgeBaseId, {
        userId: kb.userId,
        visibility: kb.visibility ?? null,
        workspaceId: kb.workspaceId ?? null,
      });

      return ctx.knowledgeRepo.reRootUnreachableDocuments(input.knowledgeBaseId);
    }),

  createKnowledgeBase: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:create'))
    .input(
      z.object({
        avatar: z.string().optional(),
        cover: z.string().optional(),
        description: z.string().optional(),
        name: z.string(),
        visibility: z.enum(['private', 'public']).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const data = await ctx.knowledgeBaseModel.create({
        avatar: input.avatar,
        description: input.description,
        name: input.name,
        settings: input.cover ? { cover: input.cover } : undefined,
        visibility: input.visibility,
      });

      return data?.id;
    }),

  copyKnowledgeBaseToWorkspace: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:create'))
    .input(
      z.object({
        id: z.string(),
        targetVisibility: z.enum(['private', 'public']).optional(),
        targetWorkspaceId: z.string().nullable(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const knowledgeBase = await ctx.knowledgeBaseModel.findById(input.id);
      if (!knowledgeBase) {
        throw new TRPCError({
          cause: { data: { code: TransferErrorCode.ResourceNotFound } },
          code: 'NOT_FOUND',
          message: 'Knowledge base not found',
        });
      }
      assertWorkspaceRowManageable(ctx, knowledgeBase.userId, 'knowledge base');

      if (input.targetWorkspaceId) {
        const canWriteTarget = await hasWorkspaceScopedPermission({
          action: 'KNOWLEDGE_BASE_CREATE',
          db: ctx.serverDB,
          userId: ctx.userId,
          workspaceId: input.targetWorkspaceId,
        });
        if (!canWriteTarget) {
          throw new TRPCError({
            cause: { data: { code: TransferErrorCode.TargetNoWriteAccess } },
            code: 'FORBIDDEN',
            message: 'No write access to target workspace',
          });
        }
      }

      const additionalSize = await ctx.knowledgeBaseModel.countFileUsage(input.id);
      await businessFileTransferStorageCheck({
        additionalSize,
        targetUserId: ctx.userId,
        targetWorkspaceId: input.targetWorkspaceId,
      });
      await assertPersonalDocumentTransferWithinCountLimit({
        getAddingCount: async () =>
          (await ctx.knowledgeBaseModel.countAuthoredDocuments?.(input.id)) ?? 0,
        getCurrentCount: async () =>
          (await new DocumentModel(ctx.serverDB, ctx.userId).countPersonalAuthoredDocuments?.()) ??
          0,
        targetUserId: ctx.userId,
        targetWorkspaceId: input.targetWorkspaceId,
      });

      return ctx.knowledgeBaseModel.copyToWorkspace(
        input.id,
        input.targetWorkspaceId,
        ctx.userId,
        input.targetVisibility,
      );
    }),

  getKnowledgeBaseById: knowledgeBaseProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }): Promise<KnowledgeBaseItem | undefined> => {
      const kb = await ctx.knowledgeBaseModel.findById(input.id);
      if (!kb) return kb;

      // Restricted KBs (resource-permission `use` level) stay mountable but
      // their detail/content view is manager-only.
      await assertKnowledgeBaseBrowsable(ctx, input.id, {
        userId: kb.userId,
        visibility: kb.visibility ?? null,
        workspaceId: kb.workspaceId ?? null,
      });

      const ownerId =
        kb.type === AGENT_SPACE_TYPE
          ? (kb.settings as { owner?: { id?: string } } | null)?.owner?.id
          : undefined;
      if (!ownerId) return kb;

      const agent = await new AgentSpaceRepository(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ).findOwner(ownerId);
      if (!agent) return kb;

      return { ...kb, agent, description: agent.description, name: agent.title || kb.name };
    }),

  getKnowledgeBases: knowledgeBaseProcedure
    .input(
      z
        .object({
          visibility: z.enum(['private', 'public']).optional(),
        })
        .optional(),
    )
    .query(
      async ({
        ctx,
        input,
      }): Promise<
        (KnowledgeBaseItem & { memberRestricted?: boolean; permissionManageable?: boolean })[]
      > => {
        const list = await ctx.knowledgeBaseModel.query({ visibility: input?.visibility });

        // Restricted KBs are fully hidden from non-privileged members here; the
        // agent knowledge picker lists them through `agent.getKnowledgeBasesAndFiles`.
        const visible = await filterRestrictedKnowledgeBases(ctx, list);

        // Managers keep seeing restricted KBs — flag them (and who may manage
        // permissions) so the client renders the lock badge and the
        // permission-page entry without a per-row permission request.
        if (!ctx.workspaceId) return visible;
        const [useLevelIds, { hasAllScope }] = await Promise.all([
          getUseLevelKnowledgeBaseIds(ctx.serverDB, ctx.workspaceId),
          getWorkspaceScopedPermissionMatches({
            action: 'KNOWLEDGE_BASE_UPDATE',
            db: ctx.serverDB,
            userId: ctx.userId,
            workspaceId: ctx.workspaceId,
          }),
        ]);
        const useLevelSet = new Set(useLevelIds);
        return visible.map((kb) => ({
          ...kb,
          memberRestricted: useLevelSet.has(kb.id),
          permissionManageable: hasAllScope || kb.userId === ctx.userId,
        }));
      },
    ),

  publishKnowledgeBaseToWorkspace: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:update'))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.workspaceId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Cannot publish a knowledge base outside of a workspace',
        });
      }

      const kb = await ctx.knowledgeBaseModel.findById(input.id);
      if (!kb) throw new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge base not found' });

      if (kb.userId !== ctx.userId) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the creator can publish a private knowledge base to the workspace',
        });
      }

      await ctx.knowledgeBaseModel.publishToWorkspace(input.id);
      return { success: true };
    }),

  /**
   * Toggle a knowledge base's workspace visibility. Creator-only. Personal
   * mode has no workspace visibility concept, so the call is rejected there.
   */
  setKnowledgeBaseVisibility: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:update'))
    .input(
      z.object({
        id: z.string(),
        visibility: z.enum(['private', 'public']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.workspaceId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Knowledge base visibility only applies inside a workspace',
        });
      }

      const kb = await ctx.knowledgeBaseModel.findById(input.id);
      if (!kb) throw new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge base not found' });

      if (kb.userId !== ctx.userId) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the creator can change a knowledge base’s visibility',
        });
      }

      await ctx.knowledgeBaseModel.setVisibility(input.id, input.visibility);
      return { success: true };
    }),

  removeAllKnowledgeBases: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:delete'))
    .mutation(async ({ ctx }) => {
      const knowledgeBases = await filterRestrictedKnowledgeBases(
        ctx,
        await ctx.knowledgeBaseModel.query(),
      );
      // Delete sequentially so a file shared by multiple target libraries is
      // re-evaluated after each membership disappears. Parallel preflights can
      // classify it as shared in every call and leave it orphaned.
      const results = [];
      for (const knowledgeBase of knowledgeBases) {
        results.push(
          await ctx.knowledgeBaseModel.deleteWithFiles(
            knowledgeBase.id,
            serverDBEnv.REMOVE_GLOBAL_FILE,
          ),
        );
      }
      const urls = results
        .flatMap((result) => result.deletedFiles)
        .map((file) => file.url)
        .filter(Boolean) as string[];
      if (urls.length > 0) {
        const fileService = new FileService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
        await fileService.deleteFiles(urls);
      }
    }),

  removeFilesFromKnowledgeBase: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:update'))
    .input(z.object({ ids: z.array(z.string()), knowledgeBaseId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const kb = await ctx.knowledgeBaseModel.findById(input.knowledgeBaseId);
      if (!kb) throw new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge base not found' });
      await assertKnowledgeBaseBrowsable(ctx, input.knowledgeBaseId, {
        userId: kb.userId,
        visibility: kb.visibility ?? null,
        workspaceId: kb.workspaceId ?? null,
      });
      await assertKnowledgeItemsAccessible(ctx, input.ids);

      return ctx.knowledgeBaseModel.removeFilesFromKnowledgeBase(input.knowledgeBaseId, input.ids);
    }),

  getAgentSpaces: knowledgeBaseProcedure.query(
    async ({ ctx }): Promise<AgentKnowledgeSpaceItem[]> => {
      const { enableAgentKnowledgeSpace } = await getServerFeatureFlagsStateFromRuntimeConfig(
        ctx.userId,
      );
      if (!enableAgentKnowledgeSpace) return [];

      const repository = new AgentSpaceRepository(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      );
      const spaces = await repository.list();

      // Same rule as the library list: a card must open for whoever can see it.
      const built = spaces.flatMap(({ id }) => (id ? [{ id }] : []));
      const browsable = new Set(
        (await filterRestrictedKnowledgeBases(ctx, built)).map(({ id }) => id),
      );

      const visible = spaces.filter(({ id }) => !id || browsable.has(id));

      const sources = await repository.readExcerptSources(
        visible.flatMap(({ recentItems }) => recentItems.slice(0, 1).map(({ id }) => id)),
      );
      const excerpts = new Map(
        sources.map(({ content, fileType, id, title }) => [
          id,
          createResourceContentPreview({ content, fileType, title: title ?? '' }),
        ]),
      );

      return visible.map((space) => ({
        ...space,
        excerpt: excerpts.get(space.recentItems[0]?.id) ?? null,
      }));
    },
  ),

  /** Prepares an agent's library for browsing and returns its id. */
  openAgentSpace: knowledgeBaseProcedure
    .input(z.object({ agentId: z.string() }))
    .mutation(async ({ ctx, input }): Promise<string> => {
      const { enableAgentKnowledgeSpace } = await getServerFeatureFlagsStateFromRuntimeConfig(
        ctx.userId,
      );
      const id = enableAgentKnowledgeSpace
        ? await openAgentSpace({
            agentId: input.agentId,
            db: ctx.serverDB,
            userId: ctx.userId,
            workspaceId: ctx.workspaceId ?? undefined,
          })
        : undefined;
      if (!id) throw new TRPCError({ code: 'NOT_FOUND', message: 'Agent not found' });

      return id;
    }),

  removeKnowledgeBase: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:delete'))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const existing = await ctx.knowledgeBaseModel.findById(input.id);
      if (!existing)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge base not found' });
      assertNotDedicatedKnowledgeBase(existing);
      await assertKnowledgeBaseBrowsable(ctx, input.id, {
        userId: existing.userId,
        visibility: existing.visibility ?? null,
        workspaceId: existing.workspaceId ?? null,
      });

      const result = await ctx.knowledgeBaseModel.deleteWithFiles(
        input.id,
        serverDBEnv.REMOVE_GLOBAL_FILE,
      );

      if (result.deletedFiles.length > 0) {
        const fileService = new FileService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
        const urls = result.deletedFiles.map((f) => f.url).filter(Boolean) as string[];
        if (urls.length > 0) {
          await fileService.deleteFiles(urls);
        }
      }
    }),

  transferKnowledgeBase: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:create'))
    .input(
      z.object({
        id: z.string(),
        targetVisibility: z.enum(['private', 'public']).optional(),
        targetWorkspaceId: z.string().nullable(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (input.targetWorkspaceId === (ctx.workspaceId ?? null)) {
        throw new TRPCError({
          cause: { data: { code: TransferErrorCode.SameWorkspace } },
          code: 'BAD_REQUEST',
          message: 'Cannot transfer to the same workspace',
        });
      }

      const knowledgeBase = await ctx.knowledgeBaseModel.findById(input.id);
      if (!knowledgeBase) {
        throw new TRPCError({
          cause: { data: { code: TransferErrorCode.ResourceNotFound } },
          code: 'NOT_FOUND',
          message: 'Knowledge base not found',
        });
      }
      assertNotDedicatedKnowledgeBase(knowledgeBase);
      assertWorkspaceRowManageable(ctx, knowledgeBase.userId, 'knowledge base');
      // The transfer rehomes every linked file/document — a non-owner member
      // must not move teammates' rows along with their own KB.
      if (
        isWorkspaceNonOwner(ctx) &&
        (await ctx.knowledgeBaseModel.hasForeignLinkedRows(input.id))
      ) {
        throw new TRPCError({
          cause: { data: { code: TransferErrorCode.OwnerOnly } },
          code: 'FORBIDDEN',
          message: "Only workspace owners can transfer a knowledge base containing others' files",
        });
      }

      if (input.targetWorkspaceId) {
        const canWriteTarget = await hasWorkspaceScopedPermission({
          action: 'KNOWLEDGE_BASE_CREATE',
          db: ctx.serverDB,
          userId: ctx.userId,
          workspaceId: input.targetWorkspaceId,
        });
        if (!canWriteTarget) {
          throw new TRPCError({
            cause: { data: { code: TransferErrorCode.TargetNoWriteAccess } },
            code: 'FORBIDDEN',
            message: 'No write access to target workspace',
          });
        }
      }

      const additionalSize = await ctx.knowledgeBaseModel.countFileUsage(input.id);
      await businessFileTransferStorageCheck({
        additionalSize,
        targetUserId: ctx.userId,
        targetWorkspaceId: input.targetWorkspaceId,
      });
      await assertPersonalDocumentTransferWithinCountLimit({
        getAddingCount: async () =>
          (await ctx.knowledgeBaseModel.countAuthoredDocuments?.(input.id)) ?? 0,
        getCurrentCount: async () =>
          (await new DocumentModel(ctx.serverDB, ctx.userId).countPersonalAuthoredDocuments?.()) ??
          0,
        targetUserId: ctx.userId,
        targetWorkspaceId: input.targetWorkspaceId,
      });

      const result = await ctx.knowledgeBaseModel.transferTo(
        input.id,
        input.targetWorkspaceId,
        ctx.userId,
        input.targetVisibility,
      );
      // Mirror the agent/document transfer paths: the source workspace's
      // permission row must not survive the move, and a public arrival gets
      // the default level in the destination.
      if (ctx.workspaceId) {
        await new ResourcePermissionModel(ctx.serverDB, ctx.workspaceId).removeAll(
          'knowledgeBase',
          input.id,
        );
      }
      if (input.targetWorkspaceId && input.targetVisibility === 'public') {
        await new ResourcePermissionModel(ctx.serverDB, input.targetWorkspaceId).setAccessLevel(
          'knowledgeBase',
          input.id,
          DEFAULT_RESOURCE_ACCESS_LEVELS.knowledgeBase,
          ctx.userId,
        );
      }
      return result;
    }),

  updateKnowledgeBase: knowledgeBaseProcedure
    .use(withScopedPermission('knowledge_base:update'))
    .input(
      z.object({
        id: z.string(),
        value: updatableKnowledgeBaseFields,
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const existing = await ctx.knowledgeBaseModel.findById(input.id);
      if (!existing) return;
      await assertKnowledgeBaseBrowsable(ctx, input.id, {
        userId: existing.userId,
        visibility: existing.visibility ?? null,
        workspaceId: existing.workspaceId ?? null,
      });

      const { cover, ...value } = input.value;
      return ctx.knowledgeBaseModel.update(
        input.id,
        cover === undefined
          ? value
          : { ...value, settings: mergeKnowledgeBaseCover(existing.settings, cover) },
      );
    }),
});
