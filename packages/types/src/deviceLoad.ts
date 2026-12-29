/** How many runs and how much load a machine carries, and whether it can take more. */

/**
 * Load average per core, in percent. macOS counts threads waiting on disk as
 * well as runnable ones, so a busy dev machine sits above 100% with CPU to
 * spare: high once threads outnumber cores, critical only at twice the cores.
 */
export const DEVICE_LOAD_THRESHOLDS = { critical: 200, high: 100 };

/**
 * A device samples every minute and uploads every five, so an online machine's
 * newest reading is at most about six minutes old. Anything older says nothing
 * about the machine now.
 */
export const DEVICE_LOAD_FRESH_MS = 7 * 60 * 1000;

const RUNS_PER_CORE = 0.6;
const MIN_RUN_CAP = 2;
/** From this share of the cap on, a machine is busy and receives no moved work. */
const BUSY_RUN_SHARE = 0.75;

/**
 * - `idle`: takes more work, its own or moved from another machine
 * - `busy`: keeps the work it is given, receives none moved here
 * - `full`: at its run cap or overloaded; new work should go elsewhere or wait
 * - `unknown`: it reports nothing current to judge by
 */
export type DeviceLoadState = 'busy' | 'full' | 'idle' | 'unknown';

export interface DeviceLoad {
  /** How many agent runs the machine should carry at once; null without a core count. */
  cap: number | null;
  cpuCount: number | null;
  cpuPercent: number | null;
  deviceId: string;
  /** Load average as a share of the cores. */
  loadPercent: number | null;
  memoryPercent: number | null;
  /** Epoch milliseconds of the reading; null when there is no current one. */
  observedAt: number | null;
  /** Agent runs whose commands execute on this machine now. */
  runs: number;
  state: DeviceLoadState;
}

/** 14 cores carry 8 runs, 18 carry 11: past that, builds and tests of one starve the others. */
export const deviceRunCap = (cpuCount: number | null | undefined): number | null =>
  cpuCount ? Math.max(MIN_RUN_CAP, Math.round(cpuCount * RUNS_PER_CORE)) : null;

/** How many more runs an idle machine takes from elsewhere before it is busy itself. */
export const deviceSpareRuns = ({ cap, runs }: Pick<DeviceLoad, 'cap' | 'runs'>): number =>
  cap === null ? 0 : Math.max(0, Math.ceil(cap * BUSY_RUN_SHARE) - runs);

export const deviceLoadState = ({
  cap,
  loadPercent,
  runs,
}: Pick<DeviceLoad, 'cap' | 'loadPercent' | 'runs'>): DeviceLoadState => {
  if (cap !== null && runs >= cap) return 'full';
  if (loadPercent !== null && loadPercent >= DEVICE_LOAD_THRESHOLDS.critical) return 'full';
  if (cap === null || loadPercent === null) return 'unknown';
  return loadPercent >= DEVICE_LOAD_THRESHOLDS.high || runs >= cap * BUSY_RUN_SHARE
    ? 'busy'
    : 'idle';
};
