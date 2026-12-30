import { type DeviceAttachment } from '@lobechat/builtin-tool-remote-device';
import { chunk, groupBy } from 'es-toolkit';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
import { DeviceModel } from '@/database/models/device';
import { DeviceWorkspaceBindingModel } from '@/database/models/deviceWorkspaceBinding';
import type { DeviceItem } from '@/database/schemas';
import {
  goServesDevices,
  readGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';
import { gatewayRequestHeaders } from '@/server/utils/gatewayHeaders';

/** What the Go gateway accepts in one request. */
const MAX_DEVICES = 64;
/** The gateway gives up after 3 seconds. A send must not wait longer for it. */
const TIMEOUT_MS = 3500;

const presenceDeviceSchema = z.object({
  capabilities: z
    .object({ ptyV1: z.enum(['cli', 'cli-dev', 'desktop', 'desktop-dev']).optional() })
    .nullish(),
  deviceId: z.string(),
  platform: z.string(),
  sessionEpoch: z.number(),
});

const response = z.object({
  devices: z.array(presenceDeviceSchema),
});

type GoPresenceDevice = z.infer<typeof presenceDeviceSchema>;

const toAttachment = (
  deviceId: string,
  row: Pick<DeviceItem, 'hostname' | 'lastSeenAt' | 'platform'>,
  presence: GoPresenceDevice,
): DeviceAttachment => {
  const lastSeen = row.lastSeenAt.toISOString();
  const channel = presence.capabilities?.ptyV1;
  return {
    channels: channel
      ? [{ channel, connectedAt: lastSeen, connectionId: String(presence.sessionEpoch) }]
      : [],
    deviceId,
    hostname: row.hostname ?? '',
    lastSeen,
    online: true,
    platform: presence.platform || row.platform || '',
  };
};

/**
 * The connected devices of one principal in a deployment where they connect to the Go gateway.
 * That gateway only knows sockets, so it is asked about the devices the registry lets this user
 * see.
 *
 * Queries BOTH canonical single-connection presence (`mode: 'canonical'`) and legacy scoped
 * presence, merging with canonical-first preference. During a rolling upgrade where the Go
 * gateway does not yet accept `mode: 'canonical'` (400), canonical queries degrade silently to
 * empty so legacy presence keeps working without interruption.
 *
 * Rejects when a legacy question stays unanswered. Never retried: a send waits for this.
 */
export async function readGoDevices(
  userId: string,
  workspaceId?: string,
): Promise<DeviceAttachment[]> {
  const deployment = readGoAgentRuntimeDeployment();
  const publicUrl = goServesDevices();
  const token = deployment?.AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN;
  if (!token || !publicUrl) return [];
  const url = deployment.AGENT_RUNTIME_DEVICE_GATEWAY_INTERNAL_URL ?? publicUrl;

  const db = await getServerDB();
  const model = new DeviceModel(db, userId, workspaceId);
  const bindingModel = new DeviceWorkspaceBindingModel(db);

  const [legacyRows, boundEntries] = await Promise.all([
    workspaceId ? model.queryWorkspaceDevices() : model.queryPersonal(),
    workspaceId ? bindingModel.listVisibleInWorkspace(workspaceId, userId) : Promise.resolve([]),
  ]);

  const legacyById = new Map(legacyRows.map((row) => [row.deviceId, row]));

  // Canonical devices to probe in `mode: 'canonical'`, plus optional legacy shadow
  // aliases in workspace scope so Phase 2 canonical connections light up legacy rows too.
  const canonicalRowById = new Map<string, DeviceItem>();
  const legacyAliasesByCanonicalId = new Map<string, Set<string>>();

  for (const row of legacyRows) {
    if (!row.canonicalDeviceUuid) {
      canonicalRowById.set(row.deviceId, row);
    }
  }
  for (const { binding, device } of boundEntries) {
    canonicalRowById.set(device.deviceId, device);
    if (binding.legacyDeviceId && binding.legacyDeviceId !== device.deviceId) {
      const aliases = legacyAliasesByCanonicalId.get(device.deviceId) ?? new Set<string>();
      aliases.add(binding.legacyDeviceId);
      legacyAliasesByCanonicalId.set(device.deviceId, aliases);
    }
  }

  const legacyPages = Object.values(groupBy(legacyRows, (row) => row.userId)).flatMap((owned) =>
    chunk(owned, MAX_DEVICES),
  );
  const canonicalPages = chunk([...canonicalRowById.values()], MAX_DEVICES);

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const headers = {
    ...gatewayRequestHeaders(token),
    'Content-Type': 'application/json',
  };

  const [legacyResults, canonicalResults] = await Promise.all([
    Promise.all(
      legacyPages.map(async (page) => {
        const reply = await fetch(`${url}/internal/v1/devices/presence`, {
          body: JSON.stringify({
            deviceIds: page.map((row) => row.deviceId),
            userId: page[0].userId,
            workspaceId: workspaceId ?? '',
          }),
          headers,
          method: 'POST',
          redirect: 'error',
          signal,
        });
        if (!reply.ok) throw new Error(`The Go device gateway answered ${reply.status}`);
        const { devices } = response.parse(await reply.json());
        const byId = new Map(page.map((row) => [row.deviceId, row]));
        return devices.flatMap((device): DeviceAttachment[] => {
          const row = byId.get(device.deviceId);
          return row ? [toAttachment(row.deviceId, row, device)] : [];
        });
      }),
    ),
    Promise.all(
      canonicalPages.map(async (page) => {
        const reply = await fetch(`${url}/internal/v1/devices/presence`, {
          body: JSON.stringify({
            deviceIds: page.map((row) => row.deviceId),
            mode: 'canonical',
          }),
          headers,
          method: 'POST',
          redirect: 'error',
          signal,
        });
        // Rolling-upgrade compatibility: an older Go gateway rejects `mode: 'canonical'`
        // with 400 because `userId` is empty. Fall back cleanly to legacy presence.
        if (reply.status === 400) return [];
        if (!reply.ok) throw new Error(`The Go device gateway answered ${reply.status}`);
        const { devices } = response.parse(await reply.json());
        const byId = new Map(page.map((row) => [row.deviceId, row]));
        return devices.flatMap((device): DeviceAttachment[] => {
          const row = byId.get(device.deviceId);
          if (!row) return [];
          const out: DeviceAttachment[] = [toAttachment(row.deviceId, row, device)];
          const aliases = legacyAliasesByCanonicalId.get(row.deviceId);
          if (aliases) {
            for (const legacyId of aliases) {
              const shadowRow = legacyById.get(legacyId) ?? row;
              out.push(toAttachment(legacyId, shadowRow, device));
            }
          }
          return out;
        });
      }),
    ),
  ]);

  // Merge by deviceId with canonical presence winning over legacy presence.
  const merged = new Map<string, DeviceAttachment>();
  for (const item of legacyResults.flat()) {
    merged.set(item.deviceId, item);
  }
  for (const item of canonicalResults.flat()) {
    merged.set(item.deviceId, item);
  }
  return [...merged.values()];
}
