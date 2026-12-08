import { type DeviceAttachment } from '@lobechat/builtin-tool-remote-device';
import { type LobeChatDatabase } from '@lobechat/database';
import { isManagedCloudDevice, sortDevicesByActivity } from '@lobechat/types';
import debug from 'debug';

import { DeviceModel } from '@/database/models/device';
import { UserModel } from '@/database/models/user';

import { deviceGateway } from './index';
import { recordDevicesSeen } from './lastSeen';
import { filterAuthorizedDevicePresence } from './scopedDevicePresence';

const log = debug('lobe-server:device-scope');

/**
 * Online devices an agent run may reach, scoped to a SINGLE principal and built
 * the way the device-settings page (`device.ts` listDevices) does — the
 * DB-registered rows merged with the live gateway pool.
 *
 * Scope is strict / mutually exclusive (mirrors `buildWorkspaceWhere`):
 * - workspace run (`workspaceId` set) → ONLY that workspace's devices. Personal
 *   devices are never exposed to a workspace conversation.
 * - personal run (no `workspaceId`) → ONLY the user's personal devices.
 *
 * Each device carries:
 * - `scope` (`personal` | `workspace`): which pool it came from.
 * - `friendlyName`: the user-set alias from the DB. The gateway only knows the
 *   raw hostname, so without this merge the device shows up as e.g.
 *   `VM-6-209-ubuntu` and the user can't recognise which machine it is.
 *
 * Rows include offline DB devices (`online: false`); callers that only want live
 * devices filter on `online`. Managed cloud devices carry `managed: true`: the
 * model-facing device tool treats them as always online (`toAvailableDevices`),
 * while `online` stays the live gateway presence that routing reads.
 *
 * The **gateway is authoritative** for liveness, while the database is
 * authoritative for workspace enrollment and visibility. Personal lookups may
 * degrade to Gateway-only transient devices during auto-registration; workspace
 * lookups fail closed when their registry query is unavailable.
 *
 * Use when:
 * - Agent planning or a server runtime needs devices eligible in one principal
 * - Device metadata must combine persistent registration with current presence
 *
 * Expects:
 * - `workspaceId`, when present, has already passed an authorized workspace scope
 *
 * Returns:
 * - Registered devices with scoped liveness, plus personal-only transient devices
 */
export const getScopedOnlineDevices = async (
  serverDB: LobeChatDatabase,
  userId: string,
  workspaceId?: string,
): Promise<DeviceAttachment[]> => {
  const deviceModel = new DeviceModel(serverDB, userId, workspaceId);
  const scope: 'personal' | 'workspace' = workspaceId ? 'workspace' : 'personal';

  const [rows, online] = await Promise.all([
    (workspaceId ? deviceModel.queryWorkspaceDevices() : deviceModel.queryPersonal()).catch(
      (error) => {
        log(
          'DB device lookup failed (scope=%s); %s: %O',
          scope,
          workspaceId ? 'failing closed' : 'using gateway only',
          error,
        );
        return [] as Awaited<ReturnType<typeof deviceModel.queryPersonal>>;
      },
    ),
    deviceGateway.queryDeviceList(userId, workspaceId),
  ]);

  // Workspace rows another member enrolled carry that member's name, so the
  // model can tell "my computer" from a colleague's public machine. One lookup
  // for all of them; a failed lookup only drops the names, never ownership.
  const otherOwnerIds = [...new Set(rows.map((row) => row.userId))].filter(
    (id): id is string => !!id && id !== userId,
  );
  const ownerNames = new Map<string, string | null>();
  if (otherOwnerIds.length > 0) {
    try {
      const owners = await UserModel.getDisplayInfoByIds(serverDB, otherOwnerIds);
      for (const owner of owners) {
        ownerNames.set(owner.id, owner.fullName || owner.username || null);
      }
    } catch (error) {
      log('device owner lookup failed: %O', error);
    }
  }

  const registeredDeviceIds = new Set(rows.map((device) => device.deviceId));
  const authorizedOnline = filterAuthorizedDevicePresence(registeredDeviceIds, online, scope);
  const liveById = new Map(authorizedOnline.map((d) => [d.deviceId, d]));
  await recordDevicesSeen(deviceModel, rows, new Set(liveById.keys()));
  const seen = new Set<string>();
  const fromDb = rows.map((row): DeviceAttachment => {
    seen.add(row.deviceId);
    const live = liveById.get(row.deviceId);
    const ownedByCaller = row.userId === userId;
    return {
      channels: live?.channels,
      deviceId: row.deviceId,
      friendlyName: row.friendlyName ?? null,
      hostname: live?.hostname ?? row.hostname ?? '',
      lastSeen: live?.lastSeen ?? row.lastSeenAt.toISOString(),
      ...(isManagedCloudDevice(row) && { managed: true }),
      online: !!live,
      ownedByCaller,
      ...(!ownedByCaller && { ownerName: ownerNames.get(row.userId) ?? null }),
      platform: live?.platform ?? row.platform ?? '',
      scope,
    };
  });
  // Personal clients register immediately before opening their socket, but a
  // short race can still expose the live connection first. Preserve that
  // compatibility only for personal scope. Workspace rows are authorization:
  // a Gateway-only connection may be a stale process that missed Unshare and
  // must never become visible or executable again.
  const transient = authorizedOnline
    .filter((d) => !seen.has(d.deviceId))
    .map((d): DeviceAttachment => ({ ...d, friendlyName: null, ownedByCaller: true, scope }));

  // Online first, then most recently active — the same order the settings list
  // and the run-target picker render, so "the first device" means the same
  // thing to the model as it does to the user reading the picker.
  return sortDevicesByActivity([...fromDb, ...transient]);
};

/**
 * Devices the MODEL may pick in one run: the run's scoped pool plus, for a
 * workspace run, the caller's own personal devices.
 *
 * `getScopedOnlineDevices` keeps the two pools apart, and routing must keep
 * using it as is. Picking is different: a member's own machine is theirs in
 * every workspace they belong to, so asking them to share it into each
 * workspace before their own conversation can use it is pure friction. Only
 * the CALLER's personal devices are added; other members' personal devices
 * and private workspace enrollments stay invisible.
 *
 * A personal device already shared into this workspace is listed once, as its
 * workspace enrollment, so the model does not see the same machine twice.
 * Personal entries keep `scope: 'personal'`; activating one makes the
 * follow-up device calls address the personal pool (`resolveRunWorkspaceId`).
 *
 * Use when:
 * - The remote-device tool lists or activates devices for a run
 * - The device tool's system prompt lists the devices the model can pick
 *
 * Do not use for routing, authorization or share-visitor runs: they need the
 * strict pool from `getScopedOnlineDevices`.
 */
export const getRunSelectableDevices = async (
  serverDB: LobeChatDatabase,
  userId: string,
  workspaceId?: string,
  /** The run's strict pool, when the caller already read it. */
  scopedDevices?: DeviceAttachment[],
): Promise<DeviceAttachment[]> => {
  const scoped = scopedDevices ?? (await getScopedOnlineDevices(serverDB, userId, workspaceId));
  if (!workspaceId) return scoped;

  const [personal, workspaceRows] = await Promise.all([
    getScopedOnlineDevices(serverDB, userId).catch((error) => {
      log('personal device lookup for workspace run failed: %O', error);
      return [] as DeviceAttachment[];
    }),
    new DeviceModel(serverDB, userId, workspaceId).queryWorkspaceDevices().catch((error) => {
      log('workspace share lookup failed: %O', error);
      return [] as Awaited<ReturnType<DeviceModel['queryWorkspaceDevices']>>;
    }),
  ]);

  const listed = new Set(scoped.map((d) => d.deviceId));
  for (const row of workspaceRows) {
    if (row.sharedFromDeviceId) listed.add(row.sharedFromDeviceId);
  }
  const ownPersonal = personal.filter((d) => !listed.has(d.deviceId));
  if (ownPersonal.length === 0) return scoped;

  return sortDevicesByActivity([...scoped, ...ownPersonal]);
};
