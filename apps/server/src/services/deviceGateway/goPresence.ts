import { type DeviceAttachment } from '@lobechat/builtin-tool-remote-device';
import { chunk, groupBy } from 'es-toolkit';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
import { DeviceModel } from '@/database/models/device';
import {
  goServesDevices,
  readGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';
import { gatewayRequestHeaders } from '@/server/utils/gatewayHeaders';

/** What the Go gateway accepts in one request. */
const MAX_DEVICES = 64;
/** The gateway gives up after 3 seconds. A send must not wait longer for it. */
const TIMEOUT_MS = 3500;

const response = z.object({
  devices: z.array(
    z.object({
      capabilities: z
        .object({ ptyV1: z.enum(['cli', 'cli-dev', 'desktop', 'desktop-dev']).optional() })
        .nullish(),
      deviceId: z.string(),
      platform: z.string(),
      sessionEpoch: z.number(),
    }),
  ),
});

/**
 * The connected devices of one principal in a deployment where they connect to the Go gateway.
 * That gateway only knows sockets, so it is asked about the devices the registry lets this user
 * see. It keys them by who enrolled them: colleagues' shared devices are separate questions.
 *
 * Rejects when a question stays unanswered. Never retried: a send waits for this.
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

  const model = new DeviceModel(await getServerDB(), userId, workspaceId);
  const rows = await (workspaceId ? model.queryWorkspaceDevices() : model.queryPersonal());
  const pages = Object.values(groupBy(rows, (row) => row.userId)).flatMap((owned) =>
    chunk(owned, MAX_DEVICES),
  );
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const online = await Promise.all(
    pages.map(async (page) => {
      const reply = await fetch(`${url}/internal/v1/devices/presence`, {
        body: JSON.stringify({
          deviceIds: page.map((row) => row.deviceId),
          userId: page[0].userId,
          workspaceId: workspaceId ?? '',
        }),
        headers: {
          ...gatewayRequestHeaders(token),
          'Content-Type': 'application/json',
        },
        method: 'POST',
        redirect: 'error',
        signal,
      });
      if (!reply.ok) throw new Error(`The Go device gateway answered ${reply.status}`);
      const { devices } = response.parse(await reply.json());
      const byId = new Map(page.map((row) => [row.deviceId, row]));
      return devices.flatMap((device): DeviceAttachment[] => {
        const row = byId.get(device.deviceId);
        if (!row) return [];
        // The gateway does not say since when a device is connected.
        const lastSeen = row.lastSeenAt.toISOString();
        const channel = device.capabilities?.ptyV1;
        return [
          {
            channels: channel
              ? [{ channel, connectedAt: lastSeen, connectionId: String(device.sessionEpoch) }]
              : [],
            deviceId: row.deviceId,
            hostname: row.hostname ?? '',
            lastSeen,
            online: true,
            platform: device.platform || row.platform || '',
          },
        ];
      });
    }),
  );
  return online.flat();
}
