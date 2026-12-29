import type { LobeChatDatabase } from '@lobechat/database';
import type { DeviceLoad, DeviceMetricSample } from '@lobechat/types';
import { DEVICE_LOAD_FRESH_MS, deviceLoadState, deviceRunCap } from '@lobechat/types';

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

export const describeDeviceLoad = (
  deviceId: string,
  runs: number,
  newest: DeviceMetricSample | undefined,
  now: number,
): DeviceLoad => {
  const cpuCount = newest?.cpuCount ?? null;
  // The core count holds for an old reading; what the machine was doing then does not.
  const current = newest && now - newest.observedAt <= DEVICE_LOAD_FRESH_MS ? newest : undefined;
  const cap = deviceRunCap(cpuCount);
  const loadPercent = percent(current?.load1, cpuCount);
  return {
    cap,
    cpuCount,
    cpuPercent:
      current?.cpuPercent === null || current?.cpuPercent === undefined
        ? null
        : Math.round(current.cpuPercent),
    deviceId,
    loadPercent,
    memoryPercent: percent(current?.memoryUsedBytes, current?.memoryTotalBytes),
    observedAt: current?.observedAt ?? null,
    runs,
    state: deviceLoadState({ cap, loadPercent, runs }),
  };
};

interface DeviceLoadScope {
  userId: string;
  workspaceId?: string;
}

const describeAll = async (
  scope: DeviceLoadScope,
  devices: readonly LoadedDevice[],
  runs: ReadonlyMap<string, { runs: number }>,
) => {
  const now = Date.now();
  const loads = await Promise.all(
    devices.map(async ({ deviceId, workspaceId }) => {
      const samples = await deviceGateway.queryDeviceMetrics({
        deviceId,
        since: now - METRIC_WINDOW_MS,
        userId: scope.userId,
        workspaceId,
      });
      return describeDeviceLoad(deviceId, runs.get(deviceId)?.runs ?? 0, samples.at(-1), now);
    }),
  );
  return new Map(loads.map((load) => [load.deviceId, load]));
};

/**
 * How loaded machines are: the agent runs executing on each, against its run
 * cap, and its latest reported load. One query for every device's runs plus one
 * gateway read per device; a device whose reading fails is `unknown`, never idle.
 */
export const readDeviceLoads = async (
  db: LobeChatDatabase,
  scope: DeviceLoadScope,
  devices: readonly LoadedDevice[],
  { startedBefore }: { startedBefore?: string } = {},
): Promise<Map<string, DeviceLoad>> => {
  if (devices.length === 0) return new Map();
  return describeAll(scope, devices, await countRunningByDevice(db, scope, { startedBefore }));
};

/**
 * The machines that carry runs now, found from the runs themselves: a queue can
 * ask before it knows which devices its next jobs go to. A machine absent from
 * the result carries nothing, so a quiet workspace costs one query.
 */
export const readCarryingDevices = async (
  db: LobeChatDatabase,
  scope: DeviceLoadScope,
): Promise<(DeviceLoad & { workspaceId?: string })[]> => {
  const running = await countRunningByDevice(db, scope);
  const devices = [...running].map(([deviceId, { workspaceId }]) => ({ deviceId, workspaceId }));
  const loads = await describeAll(scope, devices, running);
  return devices.map(({ deviceId, workspaceId }) => ({ ...loads.get(deviceId)!, workspaceId }));
};
