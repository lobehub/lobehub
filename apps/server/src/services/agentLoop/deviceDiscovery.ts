import type { DeviceAttachment } from '@lobechat/builtin-tool-remote-device';
import type { LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { DeviceModel } from '@/database/models/device';
import { resolveSoleOwnDeviceId } from '@/helpers/executionTarget';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { GatewayRoute } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { DevicePool } from '../aiAgent/pipeline/toolDiscovery/reads';
import { viewService } from './delivery';
import { type WorkspaceDeviceGrant, workspaceDeviceGrant } from './workspaceDevice';

const deviceCapabilities = z
  .object({
    loopSkillV1: z.boolean().optional(),
    loopMcpV1: z.boolean().optional(),
    loopDirectoryV1: z.boolean().optional(),
    loopFileVersionV1: z.boolean().optional(),
    loopPtyV1: z.enum(['cli', 'cli-dev', 'desktop', 'desktop-dev']).optional(),
    streaming: z.object({ desktop: z.boolean(), simulator: z.boolean() }).optional(),
  })
  .strict();

type Owner = { db: LobeChatDatabase; userId: string; workspaceId?: string };
type DevicePolicy = {
  canUseDevice: boolean;
  canUseSharedDevice?: boolean;
  requestedId?: string;
  target?: string;
};

/** Keep the directory's single, exact presence lookup for this admission.
 * Neither a different enrollment nor a later plan refresh can reuse it. */
export function projectDeviceLookup(
  owner: Owner,
  deployment: LoopDeployment,
  gateway: GatewayRoute | undefined,
  canUseSharedDevice: boolean,
) {
  let pinned: { id: string; source: ReturnType<typeof loopDeviceDiscovery> } | undefined;
  return {
    check: async (id: string) => {
      const source = loopDeviceDiscovery(owner, deployment, gateway, {
        canUseDevice: true,
        canUseSharedDevice,
        requestedId: id,
      });
      const pool = await source.read();
      if (!pool.online.some((device) => device.deviceId === id && device.online)) return false;
      pinned = { id, source: { ...source, read: async () => pool } };
      return true;
    },
    reuse: (policy: DevicePolicy) =>
      pinned &&
      policy.canUseDevice &&
      policy.requestedId === pinned.id &&
      (!pinned.source.shared.size || policy.canUseSharedDevice)
        ? pinned.source
        : undefined,
  };
}

const conflict = () =>
  new TRPCError({
    code: 'PRECONDITION_FAILED',
    message:
      'The device gateway route or capabilities changed. Refresh the device list and try again.',
  });

/** The gateway knows who is live, not who may be selected. Supply it only
 * candidates in the current authorized registry. A missing target cannot be
 * silently selected from the legacy, public or another workspace pool. */
export function loopDeviceDiscovery(
  { db, userId, workspaceId }: Owner,
  deployment: LoopDeployment,
  gateway: GatewayRoute | undefined,
  policy: DevicePolicy,
) {
  const configured = !!(
    deployment.LOOP_DEVICE_GATEWAY_URL &&
    deployment.LOOP_DEVICE_RECEIPT_TOKEN &&
    gateway &&
    ['go', 'edge'].includes(gateway.deviceAuthority) &&
    gateway.deviceRouteVersion > 0n
  );
  const skills = new Set<string>();
  const mcp = new Set<string>();
  const directories = new Set<string>();
  const fileVersions = new Set<string>();
  const shared = new Map<string, WorkspaceDeviceGrant>();
  async function read(): Promise<DevicePool> {
    shared.clear();
    skills.clear();
    mcp.clear();
    directories.clear();
    fileVersions.clear();
    const empty = { online: [], sleepingCloud: [] };
    if (!configured || !policy.canUseDevice || !gateway) return empty;
    if (!policy.requestedId && (policy.target === 'none' || policy.target === 'sandbox'))
      return empty;
    const registry = new DeviceModel(db, userId, workspaceId);
    const id = policy.requestedId;
    const registered = id
      ? [
          workspaceId
            ? await registry.findWorkspaceDeviceById(id)
            : await registry.findPersonalByDeviceId(id),
        ]
      : workspaceId
        ? await registry.queryWorkspaceDevices()
        : await registry.queryPersonal();
    // Never auto-select a colleague's device. Shared selection requires an
    // explicit binding and a negotiated worker, and never enables MCP.
    const selected = registered[0];
    const grant =
      policy.canUseSharedDevice &&
      workspaceId &&
      id &&
      selected?.userId &&
      selected.userId !== userId &&
      selected.workspaceId === workspaceId &&
      selected.visibility === 'public'
        ? await workspaceDeviceGrant(db, { userId, workspaceId }, id)
        : undefined;
    const targetUser = grant?.deviceOwnerId ?? userId;
    const candidates = registered
      .filter((device) => !!device)
      .filter(
        (device) =>
          device.userId === targetUser && (device.workspaceId ?? null) === (workspaceId ?? null),
      );
    if (!candidates.length) return empty;
    const online = await registeredPresence(
      deployment,
      gateway,
      candidates,
      userId,
      targetUser,
      workspaceId,
      {
        directories,
        fileVersions,
        skills: grant ? undefined : skills,
        mcp: grant ? undefined : mcp,
      },
    );
    if (grant && online.length) shared.set(online[0].deviceId, grant);
    return { online, sleepingCloud: [], soleOwnDeviceId: resolveSoleOwnDeviceId(online) };
  }
  return { configured, read, mcp, shared, directories, fileVersions, skills };
}

export type RegisteredDevice = Pick<
  Awaited<ReturnType<DeviceModel['queryPersonal']>>[number],
  | 'deviceId'
  | 'userId'
  | 'workspaceId'
  | 'friendlyName'
  | 'hostname'
  | 'lastSeenAt'
  | 'platform'
  | 'visibility'
>;

/** Rows are read under the caller's registry scope before querying a single
 * gateway owner. Returned presence grants neither execution nor enrollment. */
export async function registeredPresence(
  deployment: LoopDeployment,
  gateway: GatewayRoute,
  candidates: RegisteredDevice[],
  viewer: string,
  targetUser: string,
  workspaceId?: string,
  projection?: {
    directories?: Set<string>;
    fileVersions?: Set<string>;
    skills?: Set<string>;
    mcp?: Set<string>;
    picker?: boolean;
  },
) {
  if (
    candidates.some(
      (row) =>
        row.userId !== targetUser ||
        (row.workspaceId ?? null) !== (workspaceId ?? null) ||
        (viewer !== targetUser && (!workspaceId || row.visibility !== 'public')),
    )
  )
    throw conflict();
  const client = viewService(deployment);
  const online: DeviceAttachment[] = [];
  const seen = new Set<string>();
  for (let first = 0; first < candidates.length; first += 64) {
    const page = new Map(candidates.slice(first, first + 64).map((row) => [row.deviceId, row]));
    const reply = await client.listDevices(
      { userId: targetUser, workspaceId: workspaceId ?? '', deviceIds: [...page.keys()] },
      { timeoutMs: 3500 },
    );
    for (const item of reply.items) {
      const row = page.get(item.deviceId);
      if (
        !row ||
        seen.has(item.deviceId) ||
        item.authority !== gateway.deviceAuthority ||
        item.routeVersion !== gateway.deviceRouteVersion ||
        item.sessionEpoch <= 0n ||
        item.capabilitiesJson.length > 1024
      )
        throw conflict();
      seen.add(item.deviceId);
      const caps = deviceCapabilities.safeParse(JSON.parse(item.capabilitiesJson));
      if (!caps.success) throw conflict();
      if (caps.data.loopDirectoryV1) projection?.directories?.add(item.deviceId);
      if (caps.data.loopDirectoryV1 && caps.data.loopFileVersionV1)
        projection?.fileVersions?.add(item.deviceId);
      if (caps.data.loopDirectoryV1 && caps.data.loopSkillV1)
        projection?.skills?.add(item.deviceId);
      if (caps.data.loopMcpV1) projection?.mcp?.add(item.deviceId);
      const channel = projection?.picker && caps.data.loopPtyV1;
      online.push({
        // The picker uses the same last-seen fallback as other gateways without
        // a connection timestamp. Never include PTY routing in the model plan.
        ...(channel && {
          channels: [
            {
              channel,
              connectionId: item.sessionEpoch.toString(),
              connectedAt: row.lastSeenAt.toISOString(),
            },
          ],
        }),
        deviceId: row.deviceId,
        friendlyName: row.friendlyName ?? null,
        hostname: row.hostname ?? '',
        lastSeen: row.lastSeenAt.toISOString(),
        online: true,
        ownedByCaller: row.userId === viewer,
        platform: item.platform || row.platform || '',
        scope: workspaceId ? 'workspace' : 'personal',
      });
    }
  }

  return online;
}
