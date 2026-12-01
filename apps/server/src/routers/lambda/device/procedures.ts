import { recordDeviceOperation } from '@/business/server/deviceOperationAudit';
import {
  lobeWorkspaceAuth,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { DeviceModel } from '@/database/models/device';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { assertWorkspaceDeviceVisible } from '../deviceWorkspaceGuard';
import { deviceOperationRecordOf, isAuditedDeviceOperation } from './operationAudit';

// Workspace-aware (compat): with an `X-Workspace-Id` header the device list also
// surfaces the workspace's shared devices; without it, the personal path is
// unchanged (`ctx.workspaceId === undefined`).
//
// The header is a claim, so this chain verifies it (`lobeWorkspaceAuth`): a
// caller who is not an active member of that workspace gets a FORBIDDEN before
// any device row, gateway pool or workspace model is touched. It also fills
// `ctx.workspaceRole`, which the device edit/operate gates read.
//
// Every route below that takes a `deviceId` input also passes the workspace
// visibility gate — see `assertWorkspaceDeviceVisible` for why filtering the
// list paths alone is not enough.
export const deviceProcedure = wsCompatProcedure
  .use(lobeWorkspaceAuth)
  .use(serverDatabase)
  .use(async (opts) => {
    const { ctx } = opts;
    const wsId = ctx.workspaceId ?? undefined;
    const deviceModel = new DeviceModel(ctx.serverDB, ctx.userId, wsId);

    if (wsId) {
      const raw = (await opts.getRawInput()) as { deviceId?: unknown } | undefined;
      if (typeof raw?.deviceId === 'string') {
        await assertWorkspaceDeviceVisible(deviceModel, raw.deviceId);
      }
    }

    const result = await opts.next({
      ctx: {
        deviceModel,
        userId: ctx.userId,
        workspaceId: wsId,
      },
    });

    if (result.ok && isAuditedDeviceOperation(opts.path)) {
      const record = deviceOperationRecordOf({
        input: await opts.getRawInput(),
        operation: opts.path,
        userId: ctx.userId,
        workspaceId: wsId,
      });
      if (record) afterUnscoped(() => recordDeviceOperation(record));
    }

    return result;
  });
