import type { LobeChatDatabase } from '@lobechat/database';
import type { SourceDeviceMetadata } from '@lobechat/types';
import debug from 'debug';

import { DeviceModel } from '@/database/models/device';

const log = debug('lobe-server:agent-runtime:source-device');

/**
 * The device a user message was sent from, as stamped on its
 * `metadata.sourceDevice`.
 *
 * The desktop app reports its own gateway device id with every send. The id is
 * only a claim, so it is kept only when the sender has a registered row for that
 * device (their personal device, or their own enrollment of it in a workspace).
 * A claim for any other device is dropped, so a client can never point an `auto`
 * run at a machine its user does not own. Liveness is not checked here: routing
 * still requires the device to be online (`resolveExecutionPlan`).
 *
 * Returns `undefined` when no id was sent or the sender does not own it.
 */
export const resolveSourceDevice = async (
  deps: { db: LobeChatDatabase; userId: string },
  sourceDeviceId: string | undefined,
): Promise<SourceDeviceMetadata | undefined> => {
  if (!sourceDeviceId) return undefined;

  try {
    const row = await new DeviceModel(deps.db, deps.userId).findByDeviceId(sourceDeviceId);
    if (!row) {
      log('dropped source device %s: not registered to the sender', sourceDeviceId);
      return undefined;
    }

    const name = row.friendlyName || row.hostname || undefined;
    return {
      id: row.deviceId,
      ...(name ? { name } : undefined),
      ...(row.platform ? { platform: row.platform } : undefined),
    };
  } catch (error) {
    // A missing provenance hint must never fail the send.
    log('failed to resolve source device %s: %O', sourceDeviceId, error);
    return undefined;
  }
};
