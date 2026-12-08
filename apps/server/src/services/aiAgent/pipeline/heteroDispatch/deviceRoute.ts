import type { LobeChatDatabase } from '@lobechat/database';
import type { AgentRunConnection } from '@lobechat/device-gateway-client';
import debug from 'debug';

import { AgentOperationModel } from '@/database/models/agentOperation';

const log = debug('lobe-server:ai-agent-service');

/**
 * Where a device-hosted heterogeneous run's process lives, so a Stop can reach
 * it. The topic's `runningOperation` marker carries the same route, but a
 * sub-agent child only appears there while its parent's turn is running: a
 * background child outlives it, and stopping it must still find the device.
 * The operation row is that durable copy.
 */
export interface HeteroDeviceRoute {
  /**
   * The device connection the gateway sent the run to — which app and version
   * ran it. One device can hold several connections (two desktop apps, the
   * desktop app and `lh connect`), so `deviceId` alone does not say. Absent
   * when the gateway did not report it or the run was never dispatched.
   */
  connection?: AgentRunConnection;
  deviceId: string;
  deviceUserId?: string;
  deviceWorkspaceId?: string;
  /**
   * When the route was recorded (ISO time), right after the device accepted
   * the run. A device that stopped before this time cannot have lost the run;
   * one that stopped after it did. Routes recorded before this field existed
   * have none.
   */
  dispatchedAt?: string;
  heteroType: string;
  /** Same shape as a marker entry; the route's own run. */
  operationId?: string;
}

const ROUTE_KEY = 'heteroDeviceRoute';

/** Record the route on the operation row, stamped with `dispatchedAt`. Never throws. */
export const recordHeteroDeviceRoute = async (
  scope: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  operationId: string,
  route: HeteroDeviceRoute,
): Promise<void> => {
  try {
    await new AgentOperationModel(scope.db, scope.userId, scope.workspaceId).mergeMetadata(
      operationId,
      { [ROUTE_KEY]: { ...route, dispatchedAt: route.dispatchedAt ?? new Date().toISOString() } },
    );
  } catch (error) {
    log('recordHeteroDeviceRoute: op=%s failed: %O', operationId, error);
  }
};

/** The route recorded on an operation row's metadata, when there is one. */
export const readHeteroDeviceRoute = (metadata: unknown): HeteroDeviceRoute | undefined => {
  const route = (metadata as Record<string, unknown> | null | undefined)?.[ROUTE_KEY] as
    Partial<HeteroDeviceRoute> | undefined;
  if (typeof route?.deviceId !== 'string' || typeof route.heteroType !== 'string') return;
  return route as HeteroDeviceRoute;
};
