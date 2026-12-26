import {
  type DeviceAttachment,
  RemoteDeviceIdentifier,
} from '@lobechat/builtin-tool-remote-device';
import { RemoteDeviceExecutionRuntime } from '@lobechat/builtin-tool-remote-device/executionRuntime';
import { getWorkingDirEffectivePath } from '@lobechat/types';
import debug from 'debug';

import { TopicModel } from '@/database/models/topic';
import { resolveDeviceWorkingDirectoryConfig } from '@/server/services/aiAgent/resolveDeviceWorkingDirectory';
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

    const runtime = new RemoteDeviceExecutionRuntime({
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

    // A device picked mid-run reaches the next step with only its id: the
    // prompt then says the run has no working directory, and `runCommand`
    // starts in the home folder. When it is the machine the conversation's
    // directory belongs to, carry that directory with the activation, the way
    // a run that started on the device gets it from operation prep.
    const activateDevice = runtime.activateDevice.bind(runtime);
    runtime.activateDevice = async (args) => {
      const result = await activateDevice(args);
      if (!result.success || !serverDB || !context.topicId) return result;
      try {
        const workingDirectory = await resolveTopicWorkingDirectory(
          new TopicModel(serverDB, userId, context.workspaceId ?? undefined),
          context.topicId,
          args.deviceId,
          (result.state as { activatedDevice?: DeviceAttachment } | undefined)?.activatedDevice
            ?.platform,
        );
        if (!workingDirectory) return result;
        const state = (result.state ?? {}) as { metadata?: Record<string, unknown> };
        return {
          ...result,
          state: {
            ...state,
            metadata: { ...state.metadata, deviceSystemInfo: { workingDirectory } },
          },
        };
      } catch (error) {
        log('activateDevice: could not resolve the topic working directory: %O', error);
        return result;
      }
    };

    return runtime;
  },
  identifier: RemoteDeviceIdentifier,
};

/**
 * The topic's own directory on `deviceId`, if it has one there. Only the
 * topic's pin counts: it is what the person chose for this conversation, and
 * the resolver drops it on any other machine.
 */
export const resolveTopicWorkingDirectory = async (
  topicModel: Pick<TopicModel, 'findById'>,
  topicId: string,
  deviceId: string,
  devicePlatform?: string | null,
): Promise<string | undefined> => {
  const topic = await topicModel.findById(topicId);
  const metadata = topic?.metadata;
  if (!metadata?.workingDirectory && !metadata?.workingDirectoryConfig) return;
  return getWorkingDirEffectivePath(
    resolveDeviceWorkingDirectoryConfig({
      deviceId,
      devicePlatform,
      repos: metadata.repos,
      topicDeviceId: metadata.boundDeviceId,
      topicWorkingDirectory: metadata.workingDirectory,
      topicWorkingDirectoryConfig: metadata.workingDirectoryConfig,
    }),
  );
};
