import {
  CODEX_HOSTED_LOGIN_RUNTIME,
  type CodexDeviceLoginState,
  type CodexHostedLoginStatus,
  isCodingPlanDevice,
  isManagedCloudDevice,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { isDeviceAgentCoveredByPlan } from '@/business/server/deviceAgentPlanCoverage';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { DeviceModel } from '@/database/models/device';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { probeAgentRunRuntimes } from '@/server/services/aiAgent/pipeline/codexDeviceRuntime';
import { CodexHostedLoginService } from '@/server/services/codexHostedLogin';
import { isCodexSignedInOnDevice } from '@/server/services/codexHostedLogin/deviceLogin';
import { deviceGateway } from '@/server/services/deviceGateway';

/**
 * The login itself is always the caller's own, whichever workspace they are in; the workspace only
 * says where to look up a device.
 */
const hostedLoginProcedure = wsCompatProcedure
  .use(serverDatabase)
  .use(async ({ ctx, next }) =>
    next({ ctx: { hostedLogin: new CodexHostedLoginService(ctx.serverDB, ctx.userId) } }),
  );

export const codexHostedLoginRouter = router({
  /** Ask once for the code the person enters at OpenAI. */
  start: hostedLoginProcedure.mutation(async ({ ctx }) => {
    try {
      return await ctx.hostedLogin.start();
    } catch (error) {
      throw new TRPCError({
        cause: error,
        code: 'BAD_GATEWAY',
        message: 'Could not start the Codex login',
      });
    }
  }),

  /** Whether the person entered the code; keeps the login on the server once they did. */
  poll: hostedLoginProcedure
    .input(z.object({ deviceCode: z.string().max(2000) }))
    .mutation(async ({ ctx, input }) => ctx.hostedLogin.poll(input.deviceCode)),

  signOut: hostedLoginProcedure.mutation(async ({ ctx }) => ctx.hostedLogin.signOut()),

  status: hostedLoginProcedure
    .input(z.object({ agentId: z.string().optional(), deviceId: z.string().optional() }))
    .query(async ({ ctx, input }): Promise<CodexHostedLoginStatus> => {
      const account = (await ctx.hostedLogin.getAccount()) ?? null;
      if (!input.deviceId) return { account };

      const workspaceId = ctx.workspaceId ?? undefined;
      const { deviceId } = input;
      const deviceModel = new DeviceModel(ctx.serverDB, ctx.userId, workspaceId);
      const workspaceDevice = workspaceId
        ? await deviceModel.findWorkspaceDeviceById(deviceId)
        : undefined;
      const device = workspaceDevice ?? (await deviceModel.findByDeviceId(deviceId));

      const resolveDevice = async (): Promise<CodexDeviceLoginState> => {
        if (!device || !isManagedCloudDevice(device)) return 'unknown';
        const deviceScope = {
          userId: ctx.userId,
          ...(workspaceDevice && workspaceId && { workspaceId }),
        };
        if (
          isCodingPlanDevice(device) ||
          (input.agentId &&
            (await isDeviceAgentCoveredByPlan({
              ...deviceScope,
              agentId: input.agentId,
              agentType: 'codex',
              deviceId,
            })))
        )
          return 'plan';

        const [deviceSignedIn, probe] = await Promise.all([
          isCodexSignedInOnDevice(ctx.serverDB, deviceScope, device.id),
          probeAgentRunRuntimes((clientKinds) =>
            deviceGateway.readDeviceSystemInfo(ctx.userId, deviceId, deviceScope.workspaceId, {
              clientKinds,
            }),
          ),
        ]);
        const supported = probe.runtimes?.includes(CODEX_HOSTED_LOGIN_RUNTIME);

        if (account && !account.expired && supported !== false) return 'hosted';
        // Runs there take the hosted login before the machine's own, so they need a new one.
        if (account?.expired && supported) return 'signed-out';
        if (deviceSignedIn) return 'device';
        // No answer, or a client that cannot take the login: signing in would change nothing yet.
        if (!supported) return account && supported === false ? 'update-required' : 'unknown';
        return 'signed-out';
      };

      return { account, device: await resolveDevice() };
    }),
});
