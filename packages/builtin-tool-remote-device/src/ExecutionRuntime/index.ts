import { type BuiltinServerRuntimeOutput } from '@lobechat/types';

import {
  type EnvironmentBuildLogsChunk,
  type EnvironmentBuildStatusSummary,
  type EnvironmentBuildStepSummary,
  type GetEnvironmentBuildLogsParams,
  type GetEnvironmentBuildStatusParams,
} from '../types';
import { type DeviceAttachment, toAvailableDevices } from './types';

export interface RemoteDeviceRuntimeService {
  /** Read-only incremental environment build logs scoped to the authenticated principal. */
  getEnvironmentBuildLogs?: (
    buildId: string,
    options?: { limitBytes?: number; logOffset?: string },
  ) => Promise<EnvironmentBuildLogsChunk>;
  /** Read-only environment build status scoped to the authenticated principal. */
  getEnvironmentBuildStatus?: (buildId: string) => Promise<EnvironmentBuildStatusSummary>;
  queryDeviceList: () => Promise<DeviceAttachment[]>;
  /**
   * Called when the model activates a device that is not online. A host that
   * can start the device (a managed cloud device) starts it, then returns
   * `'online'` when it came online (the list is read again), `'starting'` when
   * it accepted the start (the device is activated now: it is always online
   * for the model, and its tool calls wait for it), or the result to report
   * instead. Returning `undefined` keeps the default offline answer.
   */
  resolveOfflineDevice?: (
    deviceId: string,
  ) => Promise<BuiltinServerRuntimeOutput | 'online' | 'starting' | undefined>;
}

/** A copy of `source` with only the listed keys that are set, in the listed order. */
const pickDefined = <T extends object, K extends keyof T>(source: T, keys: readonly K[]) => {
  const picked = {} as Pick<T, K>;
  for (const key of keys) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked;
};

const BUILD_STATUS_KEYS = [
  'buildKey',
  'cacheStats',
  'createdAt',
  'deduplicated',
  'deduplicatedFromBuildId',
  'envId',
  'envRevisionId',
  'errorMessage',
  'failedStep',
  'finishedAt',
  'id',
  'phase',
  'phaseDurations',
  'startedAt',
  'steps',
  'updatedAt',
] as const satisfies readonly (keyof EnvironmentBuildStatusSummary)[];

const BUILD_STEP_KEYS = [
  'cached',
  'durationMs',
  'errorMessage',
  'name',
  'status',
] as const satisfies readonly (keyof EnvironmentBuildStepSummary)[];

const BUILD_LOGS_KEYS = [
  'archived',
  'content',
  'eof',
  'nextOffset',
] as const satisfies readonly (keyof EnvironmentBuildLogsChunk)[];

const sanitizeBuildStatus = (build: EnvironmentBuildStatusSummary): EnvironmentBuildStatusSummary =>
  pickDefined(
    { ...build, steps: (build.steps ?? []).map((step) => pickDefined(step, BUILD_STEP_KEYS)) },
    BUILD_STATUS_KEYS,
  );

const sanitizeBuildLogs = (logs: EnvironmentBuildLogsChunk): EnvironmentBuildLogsChunk =>
  pickDefined(logs, BUILD_LOGS_KEYS);

const BUILD_DIAGNOSTICS_UNAVAILABLE =
  'Managed cloud device environment build diagnostics are not available in this deployment.';

export class RemoteDeviceExecutionRuntime {
  private service: RemoteDeviceRuntimeService;

  constructor(service: RemoteDeviceRuntimeService) {
    this.service = service;
  }

  async listOnlineDevices(): Promise<BuiltinServerRuntimeOutput> {
    try {
      // Managed cloud devices are always online for the model, even asleep.
      const onlineDevices = toAvailableDevices(await this.service.queryDeviceList());

      return {
        content:
          onlineDevices.length > 0
            ? JSON.stringify(onlineDevices)
            : 'No online devices found. Please make sure your desktop application is running and connected.',
        state: { devices: onlineDevices },
        success: true,
      };
    } catch (error) {
      return {
        content: `Failed to list devices: ${error instanceof Error ? error.message : String(error)}`,
        error,
        success: false,
      };
    }
  }

  async activateDevice(args: { deviceId: string }): Promise<BuiltinServerRuntimeOutput> {
    try {
      const findDevice = async () =>
        (await this.service.queryDeviceList()).find((d) => d.deviceId === args.deviceId);
      const device = await findDevice();
      let target = device?.online ? device : undefined;
      let starting = false;

      if (!target) {
        const resolved = await this.service.resolveOfflineDevice?.(args.deviceId);
        if (resolved === 'online') {
          const fresh = await findDevice();
          target = fresh?.online ? fresh : undefined;
        } else if (resolved === 'starting') {
          // Report the cloud device as online, the way the device list does.
          target = device && { ...device, online: true };
          starting = !!target;
        } else if (resolved) return resolved;
      }

      if (!target) {
        // The device list can go stale between listOnlineDevices and this call
        // (a device that showed online may have dropped in between), so point
        // the model at refreshing the list instead of leaving it with a dead
        // end — repeated blind activateDevice retries against the same stale
        // id are the observed failure mode (agent vent reports).
        return {
          content: `Device "${args.deviceId}" is not online or does not exist. Call listOnlineDevices to refresh the device list and activate a device from the fresh result. If no device is online, tell the user to connect the desktop application or cli.`,
          success: false,
        };
      }

      const name = target.friendlyName || target.hostname;
      return {
        content: starting
          ? `Device "${name}" (${target.platform}) activated successfully. It is a cloud device that is starting now; Local System tools are available, and the first call may take a little longer while it starts.`
          : `Device "${name}" (${target.platform}) activated successfully. Local System tools are now available.`,
        state: {
          activatedDevice: target,
          // `activeDeviceScope` tells the run which gateway pool the device
          // lives in: a workspace run may activate the caller's PERSONAL
          // device, whose follow-up calls must not go to the workspace pool.
          metadata: {
            activeDeviceId: args.deviceId,
            ...(target.scope && { activeDeviceScope: target.scope }),
          },
        },
        success: true,
      };
    } catch (error) {
      return {
        content: `Failed to activate device: ${error instanceof Error ? error.message : String(error)}`,
        error,
        success: false,
      };
    }
  }

  async getEnvironmentBuildStatus(
    args: GetEnvironmentBuildStatusParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    const buildId = args.buildId?.trim();
    if (!buildId) {
      return {
        content: 'A non-empty buildId is required to inspect environment build status.',
        success: false,
      };
    }

    if (!this.service.getEnvironmentBuildStatus) {
      return {
        content: BUILD_DIAGNOSTICS_UNAVAILABLE,
        success: false,
      };
    }

    try {
      const status = sanitizeBuildStatus(await this.service.getEnvironmentBuildStatus(buildId));
      return {
        content: JSON.stringify(status),
        state: { build: status },
        success: true,
      };
    } catch (error) {
      return {
        content: `Failed to get environment build status: ${error instanceof Error ? error.message : String(error)}`,
        error,
        success: false,
      };
    }
  }

  async getEnvironmentBuildLogs(
    args: GetEnvironmentBuildLogsParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    const buildId = args.buildId?.trim();
    if (!buildId) {
      return {
        content: 'A non-empty buildId is required to read environment build logs.',
        success: false,
      };
    }

    if (!this.service.getEnvironmentBuildLogs) {
      return {
        content: BUILD_DIAGNOSTICS_UNAVAILABLE,
        success: false,
      };
    }

    try {
      const logs = sanitizeBuildLogs(
        await this.service.getEnvironmentBuildLogs(buildId, {
          ...(args.limitBytes !== undefined ? { limitBytes: args.limitBytes } : {}),
          ...(args.logOffset !== undefined ? { logOffset: args.logOffset } : {}),
        }),
      );
      return {
        content: JSON.stringify({ buildId, ...logs }),
        state: { buildId, logs },
        success: true,
      };
    } catch (error) {
      return {
        content: `Failed to get environment build logs: ${error instanceof Error ? error.message : String(error)}`,
        error,
        success: false,
      };
    }
  }
}
