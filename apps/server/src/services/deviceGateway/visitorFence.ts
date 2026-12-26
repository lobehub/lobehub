/**
 * Device RPCs of the visitor fence: a visitor's own RPCs run behind it, and the
 * owner's view of what each visitor stores on the machine.
 */
import type {
  VisitorDirectoriesParams,
  VisitorDirectoriesResult,
  VisitorFence,
  VisitorFencedRpcMethod,
} from '@lobechat/types';
import { VISITOR_FENCE_RPC_METHOD } from '@lobechat/types';

import type { DeviceClientGetter } from './types';

/**
 * The RPC as this run may send it. With a fence the call has the fence's own
 * method name, so a client that does not know it refuses instead of running the
 * plain RPC on the owner's machine.
 */
export const fenceDeviceRpc = (
  rpc: { method: VisitorFencedRpcMethod; params: Record<string, unknown> },
  fence?: VisitorFence,
) => (fence ? { method: VISITOR_FENCE_RPC_METHOD, params: { ...rpc, fence } } : rpc);

interface VisitorDirectoryDevice {
  agentId: string;
  deviceId: string;
  timeout?: number;
  userId: string;
  workspaceId?: string;
}

/** Rejects with the device's reason: the owner has to know why the list is missing. */
export async function listVisitorDirectories(
  getClient: DeviceClientGetter,
  {
    agentId,
    deviceId,
    sharedPaths,
    timeout = 30_000,
    userId,
    workspaceId,
  }: VisitorDirectoryDevice & Pick<VisitorDirectoriesParams, 'sharedPaths'>,
): Promise<VisitorDirectoriesResult> {
  const client = getClient();
  if (!client) throw new Error('Device gateway not configured');
  const result = await client.invokeRpc<VisitorDirectoriesResult>(
    { deviceId, timeout, userId, workspaceId },
    { method: 'listVisitorDirectories', params: { agentId, sharedPaths } },
  );
  if (!result.success || !result.data)
    throw new Error(result.error || 'Failed to list visitor directories');
  return result.data;
}

/** Ends what every visitor of the Agent still runs on the device, for terms that just changed. */
export async function endVisitorSessions(
  getClient: DeviceClientGetter,
  { agentId, deviceId, timeout = 15_000, userId, workspaceId }: VisitorDirectoryDevice,
): Promise<void> {
  const client = getClient();
  if (!client) throw new Error('Device gateway not configured');
  const result = await client.invokeRpc(
    { deviceId, timeout, userId, workspaceId },
    { method: 'endVisitorSessions', params: { agentId } },
  );
  if (!result.success) throw new Error(result.error || 'Failed to end the visitor sessions');
}

export async function removeVisitorDirectory(
  getClient: DeviceClientGetter,
  {
    agentId,
    deviceId,
    timeout = 60_000,
    userId,
    visitorUserId,
    workspaceId,
  }: VisitorDirectoryDevice & { visitorUserId: string },
): Promise<void> {
  const client = getClient();
  if (!client) throw new Error('Device gateway not configured');
  const result = await client.invokeRpc(
    { deviceId, timeout, userId, workspaceId },
    { method: 'removeVisitorDirectory', params: { agentId, visitorUserId } },
  );
  if (!result.success) throw new Error(result.error || 'Failed to remove the visitor directory');
}
