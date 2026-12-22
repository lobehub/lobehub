import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export interface SimulatorEntry {
  name: string;
  /** e.g. `iOS 27.2` */
  runtime: string;
  state: 'booted' | 'booting' | 'shutdown';
  udid: string;
}

const execFileAsync = promisify(execFile);
const STATE_ORDER = { booted: 0, booting: 1, shutdown: 2 } as const;

/** Available iOS Simulators from `xcrun simctl list devices -j`, booted ones first. */
export const parseSimctlDevices = (output: string): SimulatorEntry[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null || !('devices' in parsed)) return [];
  const { devices } = parsed;
  if (typeof devices !== 'object' || devices === null) return [];

  const entries: SimulatorEntry[] = [];
  for (const [runtimeId, list] of Object.entries(devices)) {
    const runtime = /SimRuntime\.iOS-(\d+)-(\d+)(?:-|$)/.exec(runtimeId);
    if (!runtime || !Array.isArray(list)) continue;
    for (const device of list as Array<Record<string, unknown>>) {
      if (
        device.isAvailable !== true ||
        typeof device.udid !== 'string' ||
        typeof device.name !== 'string'
      )
        continue;
      const state =
        device.state === 'Booted' ? 'booted' : device.state === 'Booting' ? 'booting' : 'shutdown';
      entries.push({
        name: device.name,
        runtime: `iOS ${runtime[1]}.${runtime[2]}`,
        state,
        udid: device.udid,
      });
    }
  }
  return entries.sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name),
  );
};

/** A cold boot measured about 19 s; a first boot after a runtime update takes much longer. */
const BOOT_TIMEOUT_MS = 180_000;

/**
 * Boots the Simulator headless (no Simulator.app window) and resolves once it finished booting:
 * `bootstatus -b` starts the boot when needed and waits for it. Aborting stops the wait only; the
 * boot itself carries on, so the device is ready for a later selection.
 */
export const bootSimulator = async (udid: string, signal: AbortSignal) => {
  await execFileAsync('xcrun', ['simctl', 'bootstatus', udid, '-b'], {
    signal,
    timeout: BOOT_TIMEOUT_MS,
  });
};

/**
 * The pid of a booted Simulator's launchd_sim, the root of every process inside it, from
 * `ps -axo pid=,command=`: its command line names the device's data directory.
 */
export const parseLaunchdSimPid = (psOutput: string, udid: string): number | undefined => {
  const marker = `/Devices/${udid}/`;
  for (const line of psOutput.split('\n')) {
    const [pid, command] = line.trim().split(/\s+(.*)/);
    if (command?.startsWith('launchd_sim ') && command.includes(marker)) return Number(pid);
  }
  return undefined;
};

export const findSimulatorRootPid = async (udid: string): Promise<number> => {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,command='], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const pid = parseLaunchdSimPid(stdout, udid);
  if (!pid) throw new Error(`Simulator ${udid} is not running.`);
  return pid;
};

export const listSimulators = async (): Promise<SimulatorEntry[]> => {
  const { stdout } = await execFileAsync('xcrun', ['simctl', 'list', 'devices', '-j'], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return parseSimctlDevices(stdout);
};
