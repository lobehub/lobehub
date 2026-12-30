import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';
import { markSilentTRPCErrorLog } from '@/libs/trpc/utils/errorLogger';
import { signUserJWT } from '@/libs/trpc/utils/internalJwt';
import { GO_LLM_RELAY_CAPABILITY } from '@/server/modules/AgentRuntime/llmRelay/protocol';
import { knowsGoEngine } from '@/server/modules/GoAgentRuntime/clientCapabilities';
import {
  readGoAgentRuntimeDeployment,
  requireGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';
import { issueGatewayTicket } from '@/server/modules/GoAgentRuntime/tickets';
import { isOperationOwnedByAnotherUser } from '@/server/routers/lambda/_helpers/operationReadGuard';
import { openTurn } from '@/server/services/goAgentRuntime/turn/access';
import { threadTurn } from '@/server/services/goAgentRuntime/turn/view';
import { redisService } from '@/server/services/redis';

import { LlmExecutorSchema } from './execSchemas';
import { aiAgentProcedure, aiAgentWriteProcedure } from './procedures';

const ownedByAnother = () =>
  new TRPCError({
    code: 'FORBIDDEN',
    message: 'The running operation on this topic belongs to another user',
  });

export const gatewayRelayRouter = router({
  /**
   * Runs of the caller parked in `waiting_for_client`: their next LLM call needs
   * the user's device and no client took it. A client that can run the provider
   * continues them with `resumeClientLlmWait`.
   */
  listClientLlmWaits: aiAgentProcedure
    .input(
      z
        .object({
          capabilities: z.array(z.string().min(1).max(64)).max(16).optional(),
          providers: z.array(z.string().min(1)).max(256).optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      // The first clients that followed the Go engine with a ticket dropped its model calls, and
      // would only try in vain. The ones before them follow with their login and run them.
      const dropsCalls =
        knowsGoEngine(ctx.clientCapabilities) &&
        !input?.capabilities?.includes(GO_LLM_RELAY_CAPABILITY);
      return ctx.aiAgentService.listClientLlmWaits(input?.providers, dropsCalls);
    }),
  /**
   * Continue a run parked in `waiting_for_client` from the step it parked on,
   * with the calling client as the run's relay executor. `resumed: false` when
   * the run is no longer parked (already resumed, expired or stopped).
   */
  resumeClientLlmWait: aiAgentWriteProcedure
    .input(z.object({ llmExecutor: LlmExecutorSchema, operationId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      return ctx.aiAgentService.resumeFromClientLlmWait(input);
    }),
  /**
   * The tab stopped standing by on the relay channel it named in
   * `execSubAgentTask` (the sub-agent finished or was given up): end it.
   */
  releaseSubAgentLlmRelay: aiAgentWriteProcedure
    .input(z.object({ channel: z.string().min(1).max(256) }))
    .mutation(async ({ input, ctx }) => {
      return ctx.aiAgentService.releaseSubAgentLlmRelay(input.channel);
    }),
  /**
   * Mint the per-USER Gateway JWT for the multiplexed v2 WebSocket (one
   * socket per user, `GET /v2/ws`). Unlike `refreshGatewayToken` it is not
   * bound to a running operation: the user hub authorizes every `subscribe`
   * against the op's registered owner, so the token only has to carry the
   * caller's identity. Short-lived (5m) like the v1 token; the client re-mints
   * before every connect attempt.
   *
   * Blocked for restricted API keys (`TRPC_BLOCKED_PATH_PREFIXES`), like
   * `refreshGatewayToken`: the JWT it returns passes `oidcAuth` as ordinary
   * non-API-key auth, so a scoped key must never be able to mint one.
   */
  issueGatewayUserToken: aiAgentProcedure
    .input(
      z
        .object({
          engine: z.enum(['legacy', 'go-v1']),
          operationId: z.string().max(256).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      if (input?.engine !== 'go-v1') return { token: await signUserJWT(ctx.userId) };

      const deployment = requireGoAgentRuntimeDeployment();
      let projection: { operationId: string; scope: 'workspace' } | undefined;
      if (input.operationId) {
        const { scope } = await openTurn(ctx.serverDB, input.operationId, ctx);
        if (scope === 'workspace') projection = { operationId: input.operationId, scope };
      }
      return {
        engine: 'go-v1' as const,
        gatewayUrl: deployment.AGENT_RUNTIME_GATEWAY_URL,
        token: await issueGatewayTicket(ctx.userId, projection),
      };
    }),
  /**
   * Refresh Gateway JWT token for an existing operation.
   * Used when reconnecting after page reload (original token expired).
   */
  refreshGatewayToken: aiAgentProcedure
    .input(
      z.object({
        topicId: z.string(),
        thread: z
          .object({ threadId: z.string().min(1).max(512), operationId: z.string().min(1).max(256) })
          .optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      // Verify the topic belongs to this user and has a running operation.
      // Use the creator-facing finder: a creator must not mint a token
      // against a visitor's running operation; visitors use
      // `shareChat.refreshGatewayToken` instead.
      const topic = await ctx.topicModel.findOwnTopicById(input.topicId);

      // Same liveness check as `shareChat.refreshGatewayToken`: the marker is
      // cleared best-effort, so refuse to reconnect a client to a run that has
      // already ended — the client treats NOT_FOUND as "stale marker, clear it".
      const running =
        input.thread && topic && readGoAgentRuntimeDeployment()
          ? await threadTurn(ctx.serverDB, ctx, {
              threadId: input.thread.threadId,
              topicId: input.topicId,
            })
          : undefined;
      // Another turn may have followed the one the client asks about.
      const thread =
        running?.marker.operationId === input.thread?.operationId ? running : undefined;
      const runningOperation = input.thread ? thread?.marker : topic?.metadata?.runningOperation;
      if (
        !runningOperation ||
        // Nobody runs the turns of an engine this server has no longer.
        (runningOperation.engine === 'go-v1' && !readGoAgentRuntimeDeployment()) ||
        (!thread && !(await ctx.topicModel.isRunningOperationAlive(ctx.serverDB, runningOperation)))
      ) {
        // An expected answer, not a server fault: keep it out of the error log.
        const error = new TRPCError({
          cause: new Error('No running operation found on this topic'),
          code: 'NOT_FOUND',
          message: 'No running operation found on this topic',
        });
        markSilentTRPCErrorLog(error.cause);
        throw error;
      }

      if (runningOperation.engine === 'go-v1') {
        requireGoAgentRuntimeDeployment();
        const operationId = runningOperation.operationId;
        const scope = thread?.scope ?? (await openTurn(ctx.serverDB, operationId, ctx)).scope;
        // A client from before the Go engine follows a run with one socket of its own, which only
        // the owner may open. It is told so here, as for a run of the previous engine.
        if (scope === 'workspace' && !knowsGoEngine(ctx.clientCapabilities)) throw ownedByAnother();
        return {
          engine: 'go-v1' as const,
          operationId,
          scope,
          token: await issueGatewayTicket(
            ctx.userId,
            scope === 'workspace' ? { operationId, scope } : undefined,
          ),
        };
      }
      // A workspace member can read a teammate's topic, but the gateway only
      // streams an operation to the user who started it (it compares the
      // token's `sub` with the registered owner). A caller-signed token would
      // be refused as `auth_failed`, which the client reads as a dead run, so
      // refuse here instead: FORBIDDEN tells the client the run is alive but
      // not streamable to this caller. Signing for the owner is not an option
      // — `signUserJWT` mints full account access.
      if (
        await isOperationOwnedByAnotherUser({
          db: ctx.serverDB,
          operationId: runningOperation.operationId,
          userId: ctx.userId,
        })
      ) {
        throw ownedByAnother();
      }

      const [modelWait, token] = await Promise.all([
        redisService.modelWait.get(runningOperation.operationId),
        signUserJWT(ctx.userId),
      ]);
      return { ...(modelWait !== undefined && { modelWait }), token };
    }),
});
