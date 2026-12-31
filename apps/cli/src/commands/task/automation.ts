import { resolveLocalDeviceId } from '../../utils/device';

/**
 * Automation and execution-device flags shared by `task create` and
 * `task edit`. They map onto the same task columns and `config.execution` pin
 * the app's schedule panel and device picker write, so a task set up from the
 * CLI is indistinguishable from one set up in the app.
 *
 * A task only ticks once it is in the `scheduled` status: configuring it here
 * stores the plan, `task edit <id> --status scheduled` starts it.
 */
export interface TaskAutomationOptions {
  automation?: string;
  cron?: string;
  heartbeatInterval?: string;
  timezone?: string;
}

export interface TaskAutomationInput {
  automationMode?: 'heartbeat' | 'schedule' | null;
  heartbeatInterval?: number;
  schedulePattern?: string | null;
  scheduleTimezone?: string | null;
}

export const AUTOMATION_MODES = ['schedule', 'heartbeat'] as const;
type AutomationMode = (typeof AUTOMATION_MODES)[number];

/** Same floor the server enforces, checked here so the error names the flag. */
const MIN_HEARTBEAT_INTERVAL = 600;

const CLEAR_VALUES = new Set(['none', 'null']);

// An empty value is no flag at all; only an explicit none/null clears.
const readFlag = (value: string | undefined): string | null | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return CLEAR_VALUES.has(trimmed.toLowerCase()) ? null : trimmed;
};

const parseMode = (value: string): AutomationMode => {
  const mode = value.toLowerCase();
  if ((AUTOMATION_MODES as readonly string[]).includes(mode)) return mode as AutomationMode;
  throw new Error(
    `Invalid --automation "${value}". Must be one of: ${AUTOMATION_MODES.join(', ')}, none`,
  );
};

const parseInterval = (value: string | null): number => {
  // `none` on the interval means "no heartbeat", which the server spells 0.
  if (value === null) return 0;
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid --heartbeat-interval "${value}". Must be a whole number of seconds`);
  }
  const seconds = Number.parseInt(value, 10);
  if (seconds !== 0 && seconds < MIN_HEARTBEAT_INTERVAL) {
    throw new Error(
      `--heartbeat-interval must be 0 (disabled) or at least ${MIN_HEARTBEAT_INTERVAL} seconds (10 minutes)`,
    );
  }
  return seconds;
};

/**
 * Columns for `task create`. A mode is required by the dispatcher to pick the
 * task up, so `--cron` alone implies `schedule` and `--heartbeat-interval`
 * alone implies `heartbeat`; a mode without the field it runs on is refused
 * rather than stored as a task that never fires.
 */
export const toCreateAutomation = (
  options: TaskAutomationOptions,
): TaskAutomationInput | undefined => {
  const rawMode = readFlag(options.automation);
  const cron = readFlag(options.cron);
  const timezone = readFlag(options.timezone);
  const rawInterval = readFlag(options.heartbeatInterval);

  const interval = rawInterval === undefined ? undefined : parseInterval(rawInterval);
  let mode: AutomationMode | undefined = rawMode ? parseMode(rawMode) : undefined;
  if (rawMode === null) mode = undefined;
  if (!mode && cron) mode = 'schedule';
  if (!mode && interval) mode = 'heartbeat';

  if (cron && interval) {
    throw new Error('Use either --cron (schedule) or --heartbeat-interval (heartbeat), not both');
  }
  if (mode === 'schedule' && !cron) throw new Error('--automation schedule requires --cron');
  if (mode === 'heartbeat' && !interval) {
    throw new Error('--automation heartbeat requires --heartbeat-interval');
  }
  if (mode === 'heartbeat' && cron) throw new Error('--cron only applies to --automation schedule');
  if (timezone && mode !== 'schedule') throw new Error('--timezone requires --cron');

  if (!mode) return undefined;
  return mode === 'schedule'
    ? {
        automationMode: mode,
        schedulePattern: cron!,
        ...(timezone && { scheduleTimezone: timezone }),
      }
    : { automationMode: mode, heartbeatInterval: interval };
};

/**
 * Columns for `task edit`. Only the flags given are sent; `none`/`null` clears
 * a field. `--automation none` only clears the mode; a cron or interval is
 * cleared only when its own flag says so. The server checks the pattern and
 * timezone the task ends up with against its stored row.
 */
export const toEditAutomation = (
  options: TaskAutomationOptions,
): TaskAutomationInput | undefined => {
  const rawMode = readFlag(options.automation);
  const cron = readFlag(options.cron);
  const timezone = readFlag(options.timezone);
  const rawInterval = readFlag(options.heartbeatInterval);

  const input: TaskAutomationInput = {};
  if (rawMode !== undefined) input.automationMode = rawMode === null ? null : parseMode(rawMode);
  if (cron !== undefined) input.schedulePattern = cron;
  if (timezone !== undefined) input.scheduleTimezone = timezone;
  if (rawInterval !== undefined) input.heartbeatInterval = parseInterval(rawInterval);

  if (input.automationMode === 'heartbeat' && cron) {
    throw new Error('--cron only applies to --automation schedule');
  }
  if (input.automationMode === 'schedule' && input.heartbeatInterval) {
    throw new Error('--heartbeat-interval only applies to --automation heartbeat');
  }

  return Object.keys(input).length > 0 ? input : undefined;
};

/**
 * `--device` for create/edit: the device every run of the task is pinned to,
 * stored as `config.execution.boundDeviceId` — the pin the app's device picker
 * writes, unlike `task run --device`, which only targets that one run.
 *
 * Returns the device id, `null` to clear the pin (edit only), or `undefined`
 * when the flag is absent. `local` resolves to the device `lh connect`
 * registered on this machine.
 */
export const resolveDeviceFlag = (
  value: string | undefined,
  { allowClear }: { allowClear: boolean },
): string | null | undefined => {
  const device = readFlag(value);
  if (device === undefined) return undefined;
  if (device === null) {
    if (!allowClear) throw new Error('--device none only applies to task edit');
    return null;
  }
  if (device.toLowerCase() !== 'local') return device;

  const localId = resolveLocalDeviceId();
  if (!localId) {
    throw new Error(
      "No local device found. Run 'lh connect' first, then retry with --device local.",
    );
  }
  return localId;
};

/** The `task view` lines for a task's automation and pinned device. */
export const formatTaskAutomation = (task: {
  automationMode?: string | null;
  config?: Record<string, unknown> | null;
  heartbeat?: { interval?: number | null } | null;
  schedule?: { pattern?: string | null; timezone?: string | null } | null;
}): { automation: string; device?: string } => {
  const execution = task.config?.execution as Record<string, unknown> | undefined;
  const boundDeviceId =
    typeof execution?.boundDeviceId === 'string' && execution.boundDeviceId
      ? execution.boundDeviceId
      : undefined;

  let automation = 'off';
  if (task.automationMode === 'schedule') {
    const pattern = task.schedule?.pattern;
    automation = pattern
      ? `schedule "${pattern}"${task.schedule?.timezone ? ` (${task.schedule.timezone})` : ''}`
      : 'schedule (no cron set)';
  } else if (task.automationMode === 'heartbeat') {
    const interval = task.heartbeat?.interval;
    automation = interval ? `heartbeat every ${interval}s` : 'heartbeat (no interval set)';
  }

  return { automation, ...(boundDeviceId && { device: boundDeviceId }) };
};
