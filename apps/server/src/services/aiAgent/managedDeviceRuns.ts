import type { LobeChatDatabase } from '@lobechat/database';
import { isLocalHeterogeneousType } from '@lobechat/heterogeneous-agents';
import debug from 'debug';
import { eq } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas/agentOperations';
import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';
import { parkStoppedTaskRun } from '@/server/services/taskLifecycle/reconcileInterrupted';

import { AiAgentService } from './index';
import { readHeteroDeviceRoute } from './pipeline/heteroDispatch/deviceRoute';

const log = debug('lobe-server:managed-device-runs');

export interface ManagedDeviceRunInterruptResult {
  deviceCancellationConfirmed?: boolean;
  success: boolean;
}

/**
 * Stop a run a managed cloud device lost: its process died with the device (a
 * platform stop, a restart, the run time limit) and the device found the run
 * left over in its registry when it came back. The managed counterpart of the
 * `aiAgent.interruptTask` a personal device's orphan sweep calls, which a
 * managed device token cannot reach: every lambda procedure refuses it.
 *
 * Only a run dispatched to the device the token names is stopped. The
 * operation row's own device route decides, never the request: the device id
 * and gateway principal (the workspace, or for a personal device the user) it
 * was dispatched to must be the token's, and the run must be a local CLI run — the only kind whose
 * process the device can prove gone. Anything else resolves to `undefined`,
 * the same answer as an operation that does not exist.
 *
 * The stop itself is the Stop button's: the server asks this device to cancel,
 * the device confirms the process gone, and the run ends as interrupted under
 * its own owner's scope.
 */
export const interruptManagedDeviceRun = async (
  db: LobeChatDatabase,
  principal: ManagedDevicePrincipal,
  operationId: string,
): Promise<ManagedDeviceRunInterruptResult | undefined> => {
  const [row] = await db
    .select({
      metadata: agentOperations.metadata,
      topicId: agentOperations.topicId,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId))
    .limit(1);
  if (!row) return;

  const route = readHeteroDeviceRoute(row.metadata);
  const owner = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  // The principal the run was dispatched to on the gateway, which is the one
  // the token connects as. Not the run's own scope: a pool can place a run on
  // a device its starter does not own.
  const dispatchedToPrincipal = principal.workspaceId
    ? route?.deviceWorkspaceId === principal.workspaceId
    : !!route && !route.deviceWorkspaceId && (route.deviceUserId ?? owner.userId) === principal.sub;
  if (
    !route ||
    route.deviceId !== principal.deviceId ||
    !dispatchedToPrincipal ||
    !isLocalHeterogeneousType(route.heteroType)
  ) {
    log('refused op=%s for device=%s', operationId, principal.deviceId);
    return;
  }

  const topicId = row.topicId ?? undefined;
  const result = await new AiAgentService(db, owner.userId, {
    workspaceId: owner.workspaceId,
  }).interruptTask({ operationId, topicId });

  // Same follow-up as `aiAgent.interruptTask`: a Task run the stop ended reads
  // `paused` now rather than once the interrupted-run sweep finds it.
  if (topicId && (result.deviceCancellationConfirmed ?? result.success)) {
    await parkStoppedTaskRun(db, owner, { operationId, topicId }).catch((error) =>
      console.error('[managedDeviceRuns] parking the stopped task run failed', {
        error,
        operationId,
      }),
    );
  }

  return {
    deviceCancellationConfirmed: result.deviceCancellationConfirmed,
    success: result.success,
  };
};
