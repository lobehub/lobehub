import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';
import {
  killDeviceShell,
  readDeviceShellStatus,
} from '@/server/services/deviceGateway/shellCommand';

import { assertDeviceOperable } from './guards';
import { deviceProcedure } from './procedures';

const shellCommandInput = z.object({ deviceId: z.string(), shellId: z.string() });

const toTarget = (
  ctx: { userId: string; workspaceId?: string },
  input: z.infer<typeof shellCommandInput>,
) => ({
  deviceId: input.deviceId,
  shellId: input.shellId,
  userId: ctx.userId,
  workspaceId: ctx.workspaceId,
});

export const shellCommandRouter = router({
  getShellCommandStatus: deviceProcedure
    .input(shellCommandInput)
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'read a command');
      return readDeviceShellStatus(ctx.serverDB, toTarget(ctx, input));
    }),
  killShellCommand: deviceProcedure.input(shellCommandInput).mutation(async ({ ctx, input }) => {
    await assertDeviceOperable(ctx, input.deviceId, 'stop a command');
    return killDeviceShell(ctx.serverDB, toTarget(ctx, input));
  }),
});
