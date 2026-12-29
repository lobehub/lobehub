import type { LobeChatDatabase } from '@lobechat/database';
import type { DeviceLoad, DeviceMetricSample } from '@lobechat/types';
import { DEVICE_LOAD_FRESH_MS, deviceLoadState, devicePoolKey } from '@lobechat/types';

import { countRunningByDevice } from '@/database/models/agentOperationDeviceRuns';
import { deviceGateway } from '@/server/services/deviceGateway';

/** Reaches back past the last upload, so a machine with a late reading still has its core count. */
const METRIC_WINDOW_MS = 30 * 60 * 1000;

export interface LoadedDevice {
  deviceId: string;
  /** The workspace pool the device is connected in; absent for a personal device. */
  workspaceId?: string;
}

const percent = (part: number | null | undefined, whole: number | null | undefined) =>
  part === null || part === undefined || !whole ? null : Math.round((part / whole) * 100);

const describeDeviceLoad = (
  device: LoadedDevice,
  runs: number,
  newest: DeviceMetricSample | undefined,
  now: number,
): DeviceLoad => {
  const cpuCount = newest?.cpuCount ?? null;
  // The core count holds for an old reading; what the machine was doing then does not.
  const current = newest && now - newest.observedAt <= DEVICE_LOAD_FRESH_MS ? newest : undefined;
  const usage = {
    cpuPercent: percent(current?.cpuPercent, 100),
    loadPercent: percent(current?.load1, cpuCount),
    memoryPercent: percent(current?.memoryUsedBytes, current?.memoryTotalBytes),
  };
  return {
    ...device,
    ...usage,
    cpuCount,
    observedAt: current?.observedAt ?? null,
    runs,
    state: deviceLoadState(usage),
  };
};

/**
 * How loaded machines are, in the order asked: the load each last reported, and
 * the agent runs executing on it. One query for every device's runs plus one
 * gateway read per device; a device whose reading fails is `unknown`, never idle.
 */
export const readDeviceLoads = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  devices: readonly LoadedDevice[],
  { exceptOperationId }: { exceptOperationId?: string } = {},
): Promise<DeviceLoad[]> => {
  if (devices.length === 0) return [];
  const now = Date.now();
  const [runs, samples] = await Promise.all([
    countRunningByDevice(db, scope, { exceptOperationId }),
    Promise.all(
      devices.map(({ deviceId, workspaceId }) =>
        deviceGateway.queryDeviceMetrics({
          deviceId,
          since: now - METRIC_WINDOW_MS,
          userId: scope.userId,
          workspaceId,
        }),
      ),
    ),
  ]);
  return devices.map((device, index) =>
    describeDeviceLoad(device, runs.get(devicePoolKey(device)) ?? 0, samples[index].at(-1), now),
  );
};
