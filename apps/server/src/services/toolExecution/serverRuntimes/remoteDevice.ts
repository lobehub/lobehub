import {
  type DeviceAttachment,
  RemoteDeviceIdentifier,
} from '@lobechat/builtin-tool-remote-device';
import {
  RemoteDeviceExecutionRuntime,
  type RemoteDeviceRuntimeService,
} from '@lobechat/builtin-tool-remote-device/executionRuntime';
import debug from 'debug';

import * as managedDeviceBusiness from '@/business/server/managedDevice';
import { deviceGateway } from '@/server/services/deviceGateway';
import { startManagedDeviceForActivation } from '@/server/services/deviceGateway/managedDeviceWake';
import {
  filterAuthorizedDevicePresence,
  isGatewayOnlyDevicePresenceAllowed,
} from '@/server/services/deviceGateway/scopedDevicePresence';
import {
  getRunSelectableDevices,
  getScopedOnlineDevices as getScopedOnlineDevicesStrict,
} from '@/server/services/deviceGateway/scopedDevices';

import { resolveContentWorkspaceId } from './resolveWorkspaceScope';
import { type ServerRuntimeRegistration } from './types';

// Enable with DEBUG=lobe-server:remote-device (works in prod via the env var).
const log = debug('lobe-server:remote-device');

// Optional EnvBuild diagnostic exports on the `@/business/server/managedDevice`
// slot. Accessed via namespace import so deployments whose override module does
// not yet export these helpers still type-check and fall back to unavailable.
interface ManagedDeviceEnvBuildSlot {
  getEnvironmentBuildLogs?: (
    scope: { userId: string; workspaceId?: string },
    buildId: string,
    options?: { limitBytes?: number; logOffset?: string },
  ) => ReturnType<NonNullable<RemoteDeviceRuntimeService['getEnvironmentBuildLogs']>>;
  getEnvironmentBuildStatus?: (
    scope: { userId: string; workspaceId?: string },
    buildId: string,
  ) => ReturnType<NonNullable<RemoteDeviceRuntimeService['getEnvironmentBuildStatus']>>;
}

/**
 * Registers remote-device discovery for a server-side agent tool execution.
 *
 * Use when:
 * - The tools engine activates the remote-device builtin runtime
 *
 * Expects:
 * - Workspace discovery has a server database handle for registry authorization
 *
 * Returns:
 * - A runtime whose device list is scoped to one authorized principal
 *
 * Call stack:
 *
 * ToolExecutionService
 *   -> {@link remoteDeviceRuntime.factory}
 *     -> getScopedOnlineDevices
 *       -> RemoteDeviceExecutionRuntime
 */
export const remoteDeviceRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId) {
      throw new Error('userId is required for Remote Device execution');
    }

    const userId = context.userId;
    const serverDB = context.serverDB;

    // Read-only EnvBuild diagnostics strictly scoped to the authenticated
    // user's personal or workspace principal via the managedDevice slot.
    const resolveManagedDeviceScope = async () => {
      const workspaceId = await resolveContentWorkspaceId(context);
      return { userId, ...(workspaceId ? { workspaceId } : {}) };
    };

    const envBuildSlot = managedDeviceBusiness as typeof managedDeviceBusiness &
      ManagedDeviceEnvBuildSlot;
    const getEnvironmentBuildLogs = envBuildSlot.getEnvironmentBuildLogs;
    const getEnvironmentBuildStatus = envBuildSlot.getEnvironmentBuildStatus;

    return new RemoteDeviceExecutionRuntime({
      ...(getEnvironmentBuildLogs
        ? {
            getEnvironmentBuildLogs: async (buildId, options) =>
              getEnvironmentBuildLogs(await resolveManagedDeviceScope(), buildId, options),
          }
        : {}),
      ...(getEnvironmentBuildStatus
        ? {
            getEnvironmentBuildStatus: async (buildId) =>
              getEnvironmentBuildStatus(await resolveManagedDeviceScope(), buildId),
          }
        : {}),
      // Personal pool (user principal) ∪ the current workspace's shared pool
      // (workspace principal), surfaced the same way the device-settings page
      // (`device.ts` listDevices) does — DB rows merged with the live gateway
      // pool, tagged with `scope` and the user-set `friendlyName` alias so the
      // model can tell the workspace device apart from the personal one.
      queryDeviceList: async (): Promise<DeviceAttachment[]> => {
        // Resolve the workspace scope used to decide which workspace device pool
        // to include. Recovers from the running agent when the run-scoped
        // workspaceId was lost on the way to this tool call — see
        // `resolveRunWorkspaceId`. Otherwise a workspace agent would silently
        // degrade to the personal-only pool.
        //
        // The run's CONTENT workspace, not the device-addressing one: after the
        // model activates one of the caller's personal devices the addressing
        // scope turns personal, and the list must not collapse to that pool.
        const workspaceId = await resolveContentWorkspaceId(context);

        // Without a DB handle, personal scope may retain the auto-registration
        // transient fallback. Workspace scope cannot: its registry row is the
        // authorization boundary, and a raw Gateway socket may be a stale
        // process that missed Unshare.
        if (!serverDB) {
          const scope = workspaceId ? ('workspace' as const) : ('personal' as const);
          if (!isGatewayOnlyDevicePresenceAllowed(scope)) return [];
          const online = await deviceGateway.queryDeviceList(userId, workspaceId);
          return filterAuthorizedDevicePresence(new Set(), online, scope).map((d) => ({
            ...d,
            scope,
          }));
        }

        // A workspace run also lists the caller's own personal devices
        // (`getRunSelectableDevices`). A share visitor never sees them: the
        // run acts on someone else's agent.
        const devices = context.agentShareVisitor
          ? await getScopedOnlineDevicesStrict(serverDB, userId, workspaceId)
          : await getRunSelectableDevices(serverDB, userId, workspaceId);
        log(
          'listOnlineDevices: workspaceId=%o -> %d device(s): %o',
          workspaceId,
          devices.length,
          devices.map((d) => ({
            id: d.deviceId,
            name: d.friendlyName ?? d.hostname,
            online: d.online,
            scope: d.scope,
          })),
        );
        return devices;
      },
      // A managed cloud device is always online for the model: activating a
      // sleeping one starts it and activates it at once. Its Local System
      // calls wait for it (or answer DEVICE_WAKING) until it connects.
      resolveOfflineDevice: async (deviceId) => {
        if (!serverDB) return;
        return startManagedDeviceForActivation(
          {
            db: serverDB,
            userId,
            // The run's content workspace, like the device list: after a
            // personal device was activated the addressing scope is personal,
            // and a sleeping workspace cloud device the list offers must still
            // resolve. `findManagedDevice` falls back to the personal row and
            // takes the pool from the row it finds.
            workspaceId: await resolveContentWorkspaceId(context),
          },
          deviceId,
        );
      },
    });
  },
  identifier: RemoteDeviceIdentifier,
};
