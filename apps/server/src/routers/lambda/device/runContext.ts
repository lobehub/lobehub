import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { hasActiveWorkspaceMembership } from '@/database/models/workspace';
import { assertOIDCUserActive } from '@/libs/oidc-provider/access-control';
import { router } from '@/libs/trpc/lambda';
import type { HeteroOperationCapability } from '@/libs/trpc/utils/internalJwt';
import {
  signHeteroOperationJWT,
  validateHeteroOperationClaims,
} from '@/libs/trpc/utils/internalJwt';
import { issueHandCredentialTicket } from '@/server/services/managedDeviceCredential/run';

import { assertDeviceExecAllowed, assertDeviceOperable } from './guards';
import { deviceProcedure } from './procedures';

const runContextProcedure = deviceProcedure.use(({ ctx, next }) =>
  next({
    ctx: { operationModel: new AgentOperationModel(ctx.serverDB, ctx.userId, ctx.workspaceId) },
  }),
);

/**
 * A cloud run delegates a shell to a connected device, not its login. The relay
 * ticket still follows the existing exec authorization path; this procedure
 * only supplies that command's LobeHub API identity and canonical context.
 */
export const deviceRunContextRouter = router({
  /**
   * The ticket that lets the Hand of a Brain-Hand run put the credentials its requester allowed
   * into one `lh device exec` command. Only the run's own token may ask, for its own run; the
   * ticket is useless to everyone but that Hand (`issueHandCredentialTicket`).
   */
  mintHandCredentialTicket: deviceProcedure
    .input(z.object({ deviceId: z.string().min(1).max(64) }).strict())
    .mutation(async ({ ctx, input }) => {
      const auth = ctx.oidcAuth;
      const claims =
        auth?.purpose === 'hetero-operation'
          ? validateHeteroOperationClaims(auth as Record<string, unknown>)
          : null;
      if (
        !claims ||
        claims.sub !== ctx.userId ||
        (claims.workspace_id ?? undefined) !== ctx.workspaceId ||
        !claims.capabilities.includes('caller:act')
      )
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'A current agent-run sign-in is required.',
        });

      await assertOIDCUserActive(ctx.serverDB, ctx.userId);
      const ticket = await issueHandCredentialTicket(ctx.serverDB, {
        deviceId: input.deviceId,
        operationId: claims.operation_id,
        userId: ctx.userId,
        ...(ctx.workspaceId && { runWorkspaceId: ctx.workspaceId }),
      });
      return { ticket: ticket ?? null };
    }),

  mintDeviceRunContext: runContextProcedure
    .input(
      z
        .object({
          deviceId: z.string().min(1).max(64),
          operationId: z.string().min(1).max(200),
          topicId: z.string().min(1).max(200).optional(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      const auth = ctx.oidcAuth;
      const claims =
        auth?.purpose === 'hetero-operation'
          ? validateHeteroOperationClaims(auth as Record<string, unknown>)
          : null;
      // Only a cloud-injected sign-in or the current run's own caller token.
      // Ordinary OAuth sessions, API keys, model-only tokens and visitors cannot
      // turn a supplied operation ID into a run credential.
      const sandbox =
        auth?.purpose === 'cli-sandbox' &&
        auth.sub === ctx.userId &&
        auth.device_exec_operation_id === input.operationId &&
        auth.device_exec_workspace_id === (ctx.workspaceId ?? 'personal') &&
        ctx.apiKeyScopes === undefined;
      if (
        !sandbox &&
        (!claims ||
          claims.sub !== ctx.userId ||
          claims.operation_id !== input.operationId ||
          (claims.workspace_id ?? undefined) !== ctx.workspaceId ||
          !claims.capabilities.includes('caller:act'))
      ) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'A current agent-run sign-in is required.',
        });
      }

      // The authenticated principal, not a user-provided topic ID, identifies
      // the live operation. Creator-facing lookup excludes share visitor runs.
      await assertOIDCUserActive(ctx.serverDB, ctx.userId);
      const operation = await ctx.operationModel.findOwnOperationById(input.operationId);
      if (
        !operation ||
        operation.userId !== ctx.userId ||
        operation.workspaceId !== (ctx.workspaceId ?? null) ||
        operation.status !== 'running' ||
        operation.metadata?.agentShareVisitor ||
        (input.topicId !== undefined && operation.topicId !== input.topicId)
      ) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'The operation is not active in the caller scope.',
        });
      }
      if (
        ctx.workspaceId &&
        !(await hasActiveWorkspaceMembership(ctx.serverDB, {
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        }))
      ) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Workspace membership is not active.' });
      }

      const checked = await assertDeviceOperable(ctx, input.deviceId, 'run a command');
      if (!checked) throw new TRPCError({ code: 'NOT_FOUND', message: 'Device not found.' });
      // Do not spend a one-use grant twice. The existing relay-ticket mint
      // consumes it. The contextual credential is not the relay ticket.
      await assertDeviceExecAllowed(ctx, input.deviceId, { checked, consume: false });

      const capabilities: HeteroOperationCapability[] = ['caller:act'];
      if (sandbox || claims?.capabilities.includes('work:write')) capabilities.push('work:write');
      const sourceExpiry = claims?.exp ?? auth?.exp;
      const durationSeconds =
        typeof sourceExpiry === 'number' && Number.isFinite(sourceExpiry)
          ? Math.min(3600, Math.floor(sourceExpiry - Date.now() / 1000))
          : 0;
      if (durationSeconds <= 0)
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'The run sign-in expired.' });

      return {
        agentId: operation.agentId ?? '',
        deviceId: input.deviceId,
        model: operation.model ?? '',
        operationId: operation.id,
        provider: operation.provider ?? '',
        runToken: await signHeteroOperationJWT({
          capabilities,
          deviceId: input.deviceId,
          expiresIn: `${durationSeconds}s`,
          operationId: operation.id,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        }),
        topicId: operation.topicId ?? '',
        workspaceId: ctx.workspaceId ?? '',
      };
    }),
});
