import { isDesktopOidcClient, LOBOT_MOBILE_CLIENT_ID } from '@lobechat/const';
import { MAX_TOPIC_CREDENTIAL_KEYS } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { heteroAuthedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { HeteroOperationPrincipalError } from '@/server/services/heterogeneousAgent/operationPrincipal';
import {
  decideTopicCredentialRequest,
  dismissTopicCredentialRequest,
  listTopicCredentialRequests,
  requestTopicCredential,
  TopicCredentialError,
} from '@/server/services/topicCredential';

const toTRPCError = (error: unknown): never => {
  if (error instanceof TopicCredentialError)
    throw new TRPCError({ cause: error, code: error.code, message: error.message });
  if (error instanceof HeteroOperationPrincipalError)
    throw new TRPCError({
      cause: error,
      code: error.status === 401 ? 'UNAUTHORIZED' : error.status === 409 ? 'CONFLICT' : 'FORBIDDEN',
      message: error.message,
    });
  throw error;
};

/**
 * Only a person answers a credential card: their browser session, or one of the LobeHub apps they
 * signed in to. Never an API key, a run's operation token (`caller:act` included), or the `lh`
 * login an agent's shell can reach, so the agent that asked can never allow its own request.
 */
export const isPersonSession = (ctx: {
  apiKeyScopes?: unknown;
  oidcAuth?: Record<string, unknown> | null;
  oidcClientId?: string;
}) => {
  if (ctx.apiKeyScopes !== undefined) return false;
  if (!ctx.oidcAuth) return true;
  const app = isDesktopOidcClient(ctx.oidcClientId) || ctx.oidcClientId === LOBOT_MOBILE_CLIENT_ID;
  return app && ctx.oidcAuth.purpose === undefined;
};

const personProcedure = wsCompatProcedure.use(serverDatabase).use(({ ctx, next }) => {
  if (!isPersonSession(ctx))
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only the person the agent asked can answer a credential card, in LobeHub',
    });
  return next();
});

export const vaultRouter = router({
  /**
   * A run asks the person who started it for keys, on a card in its own conversation
   * (`lh vault request` outside a Channel). Only the run's operation token with `vault:request`;
   * the keys reach the agent's next run there, never this one.
   */
  requestCredential: heteroAuthedProcedure
    .use(serverDatabase)
    .input(
      z.object({
        /** The first credential. */
        key: z.string().min(1).max(100),
        /** Credentials the task needs together, all on one card. */
        keys: z.array(z.string().min(1).max(100)).min(1).max(MAX_TOPIC_CREDENTIAL_KEYS).optional(),
        /** The run's reply the card goes under (`LOBEHUB_ASSISTANT_MESSAGE_ID`). */
        messageId: z.string().min(1).max(256).optional(),
        /** Must be the token's own run when sent. */
        operationId: z.string().min(1).max(256).optional(),
        reason: z.string().max(280).optional(),
        /** Repeat it to retry without posting twice. */
        requestKey: z.string().min(1).max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const claims = ctx.heteroAuthKind === 'operation' ? ctx.heteroOperation : undefined;
      if (!claims)
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: "Credential cards are posted with the running agent's own operation token",
        });
      if (input.operationId && input.operationId !== claims.operation_id)
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Operation token does not grant this request',
        });
      try {
        return await requestTopicCredential(ctx.serverDB, { ...input, claims });
      } catch (error) {
        return toTRPCError(error);
      }
    }),

  /** The caller's own credential cards in one of their conversations, and what they allowed. */
  listCredentialRequests: personProcedure
    .input(z.object({ topicId: z.string().min(1) }))
    .query(({ ctx, input }) =>
      listTopicCredentialRequests(ctx.serverDB, {
        topicId: input.topicId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      }),
    ),

  /** The person a card asked lets its agent use the keys here, or takes them back. */
  decideCredentialRequest: personProcedure
    .input(
      z.object({ allow: z.boolean(), requestId: z.string().min(1), topicId: z.string().min(1) }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await decideTopicCredentialRequest(ctx.serverDB, {
          ...input,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
      } catch (error) {
        return toTRPCError(error);
      }
    }),

  /** The person a card asked closes it without answering, or opens it again. */
  dismissCredentialRequest: personProcedure
    .input(
      z.object({ dismiss: z.boolean(), requestId: z.string().min(1), topicId: z.string().min(1) }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await dismissTopicCredentialRequest(ctx.serverDB, {
          ...input,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
      } catch (error) {
        return toTRPCError(error);
      }
    }),
});
