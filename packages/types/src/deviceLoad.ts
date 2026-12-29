/** How loaded a machine is, judged by what it measures and never by how many runs it carries. */

interface UsageBounds {
  critical: number;
  high: number;
}

/**
 * Load average per core, in percent. macOS counts threads waiting on disk as
 * well as runnable ones, so a busy dev machine sits above 100% with CPU to
 * spare: high once threads outnumber cores, critical only at twice the cores.
 */
export const DEVICE_LOAD_THRESHOLDS: UsageBounds = { critical: 200, high: 100 };
/** CPU, memory and disk in use, in percent. */
export const DEVICE_USAGE_THRESHOLDS: UsageBounds = { critical: 95, high: 80 };

/**
 * A device samples every minute and uploads every five, so an online machine's
 * newest reading is at most about six minutes old. Anything older says nothing
 * about the machine now.
 */
export const DEVICE_LOAD_FRESH_MS = 7 * 60 * 1000;

/**
 * - `idle`: takes more work, its own or moved from another machine
 * - `busy`: keeps the work it is given, receives none moved here
 * - `overloaded`: new work goes to an idle machine when there is one, and still runs here when not
 * - `unknown`: it reports nothing current to judge by
 */
export type DeviceLoadState = 'busy' | 'idle' | 'overloaded' | 'unknown';

export interface DeviceLoad {
  cpuCount: number | null;
  cpuPercent: number | null;
  deviceId: string;
  /** Load average as a share of the cores. */
  loadPercent: number | null;
  memoryPercent: number | null;
  /** Epoch milliseconds of the reading; null when there is no current one. */
  observedAt: number | null;
  /** Agent runs whose commands execute on this machine now. Informs; it is not a limit. */
  runs: number;
  state: DeviceLoadState;
  /**
   * The workspace pool the device is connected in; absent for a personal device. Part of its
   * identity: a personal and a workspace device may carry the same id.
   */
  workspaceId?: string;
}

/** Tells apart two devices with one id in different pools. */
export const devicePoolKey = ({
  deviceId,
  workspaceId,
}: {
  deviceId: string;
  workspaceId?: string | null;
}): string => `${workspaceId ?? ''}/${deviceId}`;

const levelOf = (value: number | null, { critical, high }: UsageBounds) =>
  value === null || value < high ? 0 : value < critical ? 1 : 2;

export const deviceLoadState = ({
  cpuPercent,
  loadPercent,
  memoryPercent,
}: Pick<DeviceLoad, 'cpuPercent' | 'loadPercent' | 'memoryPercent'>): DeviceLoadState => {
  if (loadPercent === null && cpuPercent === null) return 'unknown';
  const level = Math.max(
    // Windows reports no load average, so CPU use stands in for it there. Elsewhere full use
    // of the CPU alone is a build doing its job, not a machine out of room.
    loadPercent === null
      ? levelOf(cpuPercent, DEVICE_USAGE_THRESHOLDS)
      : levelOf(loadPercent, DEVICE_LOAD_THRESHOLDS),
    levelOf(memoryPercent, DEVICE_USAGE_THRESHOLDS),
  );
  return level === 2 ? 'overloaded' : level === 1 ? 'busy' : 'idle';
};
