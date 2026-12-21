import { resolveAgentInboxAgentId } from '@lobechat/const';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { ApiKeyModel } from '@/database/models/apiKey';
import { appEnv } from '@/envs/app';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { AgentInboxError, AgentInboxService } from '@/server/services/agentInbox';

const TRPC_CODES = {
  400: 'BAD_REQUEST',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'UNPROCESSABLE_CONTENT',
  501: 'NOT_IMPLEMENTED',
} as const;

const agentInboxProcedure = wsCompatProcedure.use(serverDatabase);

/**
 * The owner's view of a hosted External Agent's inbox, for its page in the app. The agent itself
 * reads and answers the inbox over REST with its inbox key (`/api/v1/agent/inbox`); keys are minted
 * with `apiKey.createAgentInboxKey` and revoked with the owner's other keys.
 */
export const agentInboxRouter = router({
  /** The inbox's address, the keys that speak for this agent, and the runs still waiting on it. */
  overview: agentInboxProcedure
    .input(z.object({ agentId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId ?? undefined;
      const service = new AgentInboxService(ctx.serverDB, ctx.userId, workspaceId, input.agentId);

      let runs;
      try {
        runs = await service.peekRuns();
      } catch (error) {
        if (error instanceof AgentInboxError)
          throw new TRPCError({ code: TRPC_CODES[error.status], message: error.message });
        throw error;
      }

      const keys = (await new ApiKeyModel(ctx.serverDB, ctx.userId, workspaceId).queryMetadata())
        .filter(
          (key) =>
            key.userId === ctx.userId && resolveAgentInboxAgentId(key.scopes) === input.agentId,
        )
        .map(({ createdAt, enabled, expiresAt, id, lastUsedAt, name }) => ({
          createdAt,
          enabled,
          expiresAt,
          id,
          lastUsedAt,
          name,
        }));

      return {
        endpoint: new URL('/api/v1/agent/inbox', appEnv.APP_URL).toString(),
        keys,
        runs,
      };
    }),
});
