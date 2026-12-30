import { SKILL_CHANGE_TYPES } from '@lobechat/builtin-tool-skills';
import type { SkillVersionOrigin } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { SkillRegistryError, SkillRegistryService } from '@/server/services/skillRegistry';
import { createSkillAuthoringService } from '@/server/services/skillRegistry/skillAuthoring';

/**
 * Registry codes travel as tRPC codes so the browser executor can map them
 * back (`src/services/agentSkillRegistry.ts`) and give the model the same
 * recovery hint the server runtime gives.
 */
const toTRPCCode = (code: SkillRegistryError['code']) => {
  switch (code) {
    case 'AGENT_NOT_FOUND':
    case 'NOT_FOUND': {
      return 'NOT_FOUND' as const;
    }
    case 'FORBIDDEN': {
      return 'FORBIDDEN' as const;
    }
    case 'NAME_TAKEN': {
      return 'CONFLICT' as const;
    }
    case 'STALE': {
      return 'PRECONDITION_FAILED' as const;
    }
    default: {
      return 'BAD_REQUEST' as const;
    }
  }
};

const handleRegistryError = (error: unknown): never => {
  if (error instanceof SkillRegistryError)
    throw new TRPCError({ cause: error, code: toTRPCCode(error.code), message: error.message });
  throw error;
};

const procedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  return opts.next({
    ctx: {
      agentSkills: createSkillAuthoringService(
        new SkillRegistryService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined),
      ),
    },
  });
});

// Same gate as the skills library writes: viewers are kept out in a workspace.
const writeProcedure = procedure.use(withScopedPermission('agent:update'));

const fileSchema = z.object({ content: z.string(), path: z.string().min(1) });
const targetSchema = { id: z.string().optional(), name: z.string().optional() };

/** The operation the write ran in; the origin is always this agent, set here. */
const agentOrigin = (agentId: string, operationId?: string): SkillVersionOrigin => ({
  agentId,
  kind: 'agent',
  ...(operationId ? { operationId } : {}),
});

/**
 * An agent's own skills, for the skills tool's authoring APIs
 * (`builtin-skills` listSkills / getSkill / createSkill / updateSkill) when
 * the browser drives the run (no agent gateway). Gateway runs call the
 * registry directly through the tool's server runtime.
 */
export const agentSkillRegistryRouter = router({
  createSkill: writeProcedure
    .input(
      z.object({
        agentId: z.string(),
        body: z.string(),
        description: z.string(),
        files: z.array(fileSchema).optional(),
        name: z.string(),
        note: z.string().trim().min(1),
        operationId: z.string().optional(),
        // Optional: released clients send a note alone.
        summary: z.string().trim().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { operationId, ...params } = input;
      return ctx.agentSkills
        .createSkill({ ...params, origin: agentOrigin(input.agentId, operationId) })
        .catch(handleRegistryError);
    }),

  getSkill: procedure
    .input(z.object({ agentId: z.string(), ...targetSchema }))
    .query(async ({ ctx, input }) => ctx.agentSkills.getSkill(input).catch(handleRegistryError)),

  listSkills: procedure
    .input(z.object({ agentId: z.string() }))
    .query(async ({ ctx, input }) => ctx.agentSkills.listSkills(input).catch(handleRegistryError)),

  updateSkill: writeProcedure
    .input(
      z.object({
        agentId: z.string(),
        ...targetSchema,
        baseVersion: z.number().int().optional(),
        body: z.string().optional(),
        changeType: z.enum(SKILL_CHANGE_TYPES).optional(),
        description: z.string().optional(),
        files: z
          .object({
            remove: z.array(z.string()).optional(),
            upsert: z.array(fileSchema).optional(),
          })
          .optional(),
        note: z.string().trim().min(1),
        operationId: z.string().optional(),
        // Optional: released clients send a note alone.
        summary: z.string().trim().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { operationId, ...params } = input;
      return ctx.agentSkills
        .updateSkill({ ...params, origin: agentOrigin(input.agentId, operationId) })
        .catch(handleRegistryError);
    }),
});
