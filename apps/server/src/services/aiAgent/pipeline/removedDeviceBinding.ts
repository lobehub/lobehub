import type { LobeChatDatabase } from '@lobechat/database';
import debug from 'debug';

import { DeviceModel } from '@/database/models/device';
import { deviceGateway } from '@/server/services/deviceGateway';

const log = debug('lobe-server:ai-agent-service');

const NONE: ReadonlySet<string> = new Set();

/**
 * Which of `candidateIds` name no device this caller can reach any more: no
 * personal row, no visible row in the run's workspace, and no live personal
 * connection that has yet to register. The same pool the device picker lists
 * (`listDevices`), so a run and the composer agree on what "removed" means.
 *
 * A device that is merely offline keeps its row and is not removed. Without a
 * device gateway nothing routes to a device, and a failed lookup proves
 * nothing, so both answer "none removed".
 */
export const findRemovedDeviceIds = async (
  deps: { db: LobeChatDatabase; userId: string },
  workspaceId: string | undefined,
  candidateIds: (string | null | undefined)[],
): Promise<ReadonlySet<string>> => {
  const ids = [...new Set(candidateIds.filter((id): id is string => !!id))];
  if (ids.length === 0 || !deviceGateway.isConfigured) return NONE;

  try {
    const deviceModel = new DeviceModel(deps.db, deps.userId, workspaceId);
    const [personalRows, workspaceRows] = await Promise.all([
      deviceModel.queryPersonal(),
      workspaceId ? deviceModel.queryWorkspaceDevices() : [],
    ]);
    const registered = new Set([...personalRows, ...workspaceRows].map((row) => row.deviceId));
    const unregistered = ids.filter((id) => !registered.has(id));
    if (unregistered.length === 0) return NONE;

    // A personal client opens its socket just before its row is written, and
    // the picker lists that live connection too.
    const live = new Set(
      (await deviceGateway.queryDeviceList(deps.userId)).map((device) => device.deviceId),
    );
    const removed = unregistered.filter((id) => !live.has(id));
    if (removed.length > 0) log('execAgent: bound device(s) no longer exist: %o', removed);

    return new Set(removed);
  } catch (error) {
    log('execAgent: failed to check bound devices against the registry: %O', error);
    return NONE;
  }
};
