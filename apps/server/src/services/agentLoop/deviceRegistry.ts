import type { DeviceAttachment } from '@lobechat/builtin-tool-remote-device';
import pMap from 'p-map';

import { requireLoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { negotiate, requireFeatures } from './capabilities';
import { type RegisteredDevice, registeredPresence } from './deviceDiscovery';
import { workspaceDeviceFeature } from './workspaceDevice';

/** Presence in the device picker is scoped to the visible registrations.
 * A workspace entry may be public without granting any right to execute. */
export async function loopRegistryPresence(
  viewer: string,
  workspaceId: string | undefined,
  personal: RegisteredDevice[],
  workspace: RegisteredDevice[],
): Promise<[DeviceAttachment[], DeviceAttachment[]]> {
  const config = requireLoopDeployment();
  const own = personal.filter((row) => row.userId === viewer && !row.workspaceId);
  const visible = workspace.filter(
    (row) =>
      workspaceId &&
      row.workspaceId === workspaceId &&
      (row.userId === viewer || row.visibility === 'public'),
  );
  if (
    !config.LOOP_DEVICE_GATEWAY_URL ||
    !config.LOOP_DEVICE_RECEIPT_TOKEN ||
    (!own.length && !visible.length)
  )
    return [[], []];
  const { gateway, supported } = await negotiate(config);
  requireFeatures(supported, ['device.v1']);
  if (gateway.deviceAuthority === 'disabled') return [[], []];
  const scopes = new Map<string, RegisteredDevice[]>();
  for (const row of visible) {
    if (row.userId !== viewer && !supported.includes(workspaceDeviceFeature)) continue;
    const group = scopes.get(row.userId) ?? [];
    group.push(row);
    scopes.set(row.userId, group);
  }
  const [userDevices, workspaceGroups] = await Promise.all([
    own.length
      ? registeredPresence(config, gateway, own, viewer, viewer, undefined, { picker: true })
      : [],
    pMap(
      scopes,
      ([owner, rows]) =>
        registeredPresence(config, gateway, rows, viewer, owner, workspaceId, { picker: true }),
      { concurrency: 4 },
    ),
  ]);
  return [userDevices, workspaceGroups.flat()];
}
