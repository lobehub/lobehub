import { AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE } from '@lobechat/device-control/agent-credentials';
import { isHiddenBrainDevice } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { recordDeviceOperation } from '@/business/server/deviceOperationAudit';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { DeviceModel } from '@/database/models/device';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { assertWorkspaceDeviceVisible } from '../deviceWorkspaceGuard';
import { HIDDEN_BRAIN_OPERABLE_REFUSAL } from './guards';
import { deviceOperationRecordOf, isAuditedDeviceOperation } from './operationAudit';

// Workspace-aware (compat): with an `X-Workspace-Id` header the device list also
// surfaces the workspace's shared devices; without it, the personal path is
// unchanged (`ctx.workspaceId === undefined`).
//
// Every route below that takes a `deviceId` input also passes:
// - the workspace visibility gate (`assertWorkspaceDeviceVisible`), and
// - the hidden coding-plan Brain lockdown (`isHiddenBrainDevice`), so no
//   read-only file/git/info query or registration edit can target a Brain node.
export const deviceProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;
  const deviceModel = new DeviceModel(ctx.serverDB, ctx.userId, wsId);

  let prefetchedPersonalDevice:
    | {
        deviceId: string;
        row: Awaited<ReturnType<DeviceModel['findPersonalByDeviceId']>>;
      }
    | undefined;

  const raw = (await opts.getRawInput()) as { deviceId?: unknown } | undefined;
  if (typeof raw?.deviceId === 'string') {
    if (wsId) {
      await assertWorkspaceDeviceVisible(deviceModel, raw.deviceId);
    } else if (typeof deviceModel.findPersonalByDeviceId === 'function') {
      const row = await deviceModel.findPersonalByDeviceId(raw.deviceId);
      if (row && isHiddenBrainDevice(row)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: HIDDEN_BRAIN_OPERABLE_REFUSAL });
      }
      prefetchedPersonalDevice = { deviceId: raw.deviceId, row };
    }
  }

  const result = await opts.next({
    ctx: {
      deviceModel,
      prefetchedPersonalDevice,
      userId: ctx.userId,
      workspaceId: wsId,
    },
  });

  if (isAuditedDeviceOperation(opts.path)) {
    const deniedCredential =
      !result.ok && result.error.message.includes(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);
    if (result.ok || deniedCredential) {
      const record = deviceOperationRecordOf({
        input: await opts.getRawInput(),
        operation: opts.path,
        userId: ctx.userId,
        workspaceId: wsId,
      });
      if (record) {
        afterUnscoped(() =>
          recordDeviceOperation(
            deniedCredential ? { ...record, outcome: 'denied_credential_access' } : record,
          ),
        );
      }
    }
  }

  return result;
});
