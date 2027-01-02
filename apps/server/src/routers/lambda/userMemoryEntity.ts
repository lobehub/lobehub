import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { UserMemoryEntityError, UserMemoryEntityModel } from '@/database/models/userMemory';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';

const entityTypeSchema = z.enum([
  'self',
  'person',
  'org',
  'customer',
  'investor',
  'product',
  'repo',
  'project',
  'place',
  'concept',
  'term',
  'other',
]);

const entityStateSchema = z.enum(['hypothesis', 'active', 'superseded', 'rejected']);
const entityVisibilitySchema = z.enum(['private', 'public']);
const entityNameKindSchema = z.enum(['alias', 'former', 'wrong']);
const edgeRelationSchema = z.enum([
  'mentions',
  'distinct_from',
  'supersedes',
  'contradicts',
  'related_to',
]);
const entityScopeSchema = z.enum(['all', 'personal', 'workspace']);

const glossaryMetaSchema = z.object({
  autoMatch: z.boolean().optional(),
  enabled: z.boolean(),
  icon: z.string().trim().max(512).nullable().optional(),
  shortDefinition: z.string().trim().max(500).nullable().optional(),
  url: z.string().trim().max(2048).nullable().optional(),
});

const mapEntityError = (error: unknown): never => {
  if (error instanceof UserMemoryEntityError) {
    const codeMap = {
      CONFLICT: 'CONFLICT',
      FORBIDDEN: 'FORBIDDEN',
      INVALID_INPUT: 'BAD_REQUEST',
      NOT_FOUND: 'NOT_FOUND',
    } as const;
    throw new TRPCError({ code: codeMap[error.code], message: error.message });
  }
  throw error;
};

const entityProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  return opts.next({
    ctx: {
      entityModel: new UserMemoryEntityModel(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ),
    },
  });
});

const entityWriteProcedure = entityProcedure.use(withScopedPermission('message:create'));

export const userMemoryEntityRouter = router({
  addName: entityWriteProcedure
    .input(
      z.object({
        entityId: z.string().min(1),
        kind: entityNameKindSchema.optional(),
        name: z.string().trim().min(1).max(255),
        reason: z.string().trim().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.addName(input.entityId, input.name, input.kind, {
          reason: input.reason,
        });
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  create: entityWriteProcedure
    .input(
      z.object({
        agentId: z.string().nullable().optional(),
        description: z.string().max(10_000).nullable().optional(),
        glossary: glossaryMetaSchema.nullable().optional(),
        isSelf: z.boolean().optional(),
        name: z.string().trim().min(1).max(255),
        names: z
          .array(
            z.object({
              kind: entityNameKindSchema.optional(),
              name: z.string().trim().min(1).max(255),
            }),
          )
          .max(50)
          .optional(),
        parentEntityId: z.string().nullable().optional(),
        projectId: z.string().nullable().optional(),
        reason: z.string().trim().max(500).optional(),
        relationship: z.string().max(255).nullable().optional(),
        role: z.string().max(255).nullable().optional(),
        scope: z.enum(['personal', 'workspace']).optional(),
        state: entityStateSchema.optional(),
        type: entityTypeSchema.optional(),
        visibility: entityVisibilitySchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.create(input);
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  delete: entityWriteProcedure
    .input(
      z.object({
        id: z.string().min(1),
        reason: z.string().trim().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.delete(input.id, { reason: input.reason });
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  getDetail: entityProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      return ctx.entityModel.getDetail(input.id);
    }),

  link: entityWriteProcedure
    .input(
      z.object({
        reason: z.string().trim().max(500).optional(),
        relation: edgeRelationSchema,
        sourceEntityId: z.string().min(1),
        targetEntityId: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.linkEntities(
          input.sourceEntityId,
          input.targetEntityId,
          input.relation,
          { reason: input.reason },
        );
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  list: entityProcedure
    .input(
      z
        .object({
          aiGeneratedOnly: z.boolean().optional(),
          autoMatchOnly: z.boolean().optional(),
          glossaryOnly: z.boolean().optional(),
          includeSuperseded: z.boolean().optional(),
          limit: z.number().int().min(1).max(500).optional(),
          offset: z.number().int().min(0).optional(),
          publicOnly: z.boolean().optional(),
          query: z.string().max(255).optional(),
          scope: entityScopeSchema.optional(),
          states: z.array(entityStateSchema).optional(),
          types: z.array(entityTypeSchema).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return ctx.entityModel.list(input ?? {});
    }),

  markDistinct: entityWriteProcedure
    .input(
      z.object({
        entityAId: z.string().min(1),
        entityBId: z.string().min(1),
        reason: z.string().trim().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.markDistinct(input.entityAId, input.entityBId, {
          reason: input.reason,
        });
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  merge: entityWriteProcedure
    .input(
      z.object({
        keepSourceNameAs: entityNameKindSchema.optional(),
        reason: z.string().trim().max(500).optional(),
        sourceEntityId: z.string().min(1),
        targetEntityId: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.merge(input);
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  removeName: entityWriteProcedure
    .input(
      z.object({
        entityId: z.string().min(1),
        nameId: z.string().uuid(),
        reason: z.string().trim().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.removeName(input.entityId, input.nameId, {
          reason: input.reason,
        });
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  resolveNames: entityProcedure
    .input(
      z.object({
        includeHypothesis: z.boolean().optional(),
        names: z.array(z.string().max(255)).max(200),
        publicOnly: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return ctx.entityModel.resolveNames(input);
    }),

  setState: entityWriteProcedure
    .input(
      z.object({
        enableGlossary: z.boolean().optional(),
        id: z.string().min(1),
        reason: z.string().trim().max(500).optional(),
        state: entityStateSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.setState(input.id, input.state, {
          enableGlossary: input.enableGlossary,
          reason: input.reason,
        });
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  suggest: entityProcedure
    .input(
      z.object({
        glossaryOnly: z.boolean().optional(),
        includeHypothesis: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        publicOnly: z.boolean().optional(),
        query: z.string().max(255),
      }),
    )
    .query(async ({ ctx, input }) => {
      return ctx.entityModel.suggest(input);
    }),

  unlink: entityWriteProcedure
    .input(z.object({ edgeId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.unlinkEntities(input.edgeId);
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  update: entityWriteProcedure
    .input(
      z.object({
        data: z.object({
          description: z.string().max(10_000).nullable().optional(),
          glossary: glossaryMetaSchema.nullable().optional(),
          name: z.string().trim().min(1).max(255).optional(),
          parentEntityId: z.string().nullable().optional(),
          reason: z.string().trim().max(500).optional(),
          relationship: z.string().max(255).nullable().optional(),
          role: z.string().max(255).nullable().optional(),
          state: entityStateSchema.optional(),
          type: entityTypeSchema.optional(),
          userLocked: z.boolean().optional(),
          visibility: entityVisibilitySchema.optional(),
        }),
        id: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.update(input.id, input.data);
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  updateNameKind: entityWriteProcedure
    .input(
      z.object({
        entityId: z.string().min(1),
        kind: entityNameKindSchema,
        nameId: z.string().uuid(),
        reason: z.string().trim().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.updateNameKind(input.entityId, input.nameId, input.kind, {
          reason: input.reason,
        });
      } catch (error) {
        return mapEntityError(error);
      }
    }),

  verify: entityWriteProcedure
    .input(
      z.object({
        enableGlossary: z.boolean().optional(),
        id: z.string().min(1),
        reason: z.string().trim().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.entityModel.verify(input.id, {
          enableGlossary: input.enableGlossary,
          reason: input.reason,
        });
      } catch (error) {
        return mapEntityError(error);
      }
    }),
});

export type UserMemoryEntityRouter = typeof userMemoryEntityRouter;
