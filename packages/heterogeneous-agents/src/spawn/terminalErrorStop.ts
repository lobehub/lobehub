const DEFAULT_TERMINAL_ERROR_STOP_GRACE_MS = 5000;
const DEFAULT_TERMINAL_ERROR_KILL_GRACE_MS = 5000;

const readPositiveMs = (envKey: string, fallback: number): number => {
  const raw = process.env[envKey];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export interface TerminalErrorStopGuard {
  /** Stop any pending wind-down timers (e.g. once the process exits or is cancelled). */
  clear: () => void;
  /** Arm the one-shot SIGTERM -> SIGKILL wind-down after a terminal `error` event. */
  schedule: () => void;
  /** True once this guard has escalated to signaling the process. */
  readonly triggered: boolean;
}

export interface CreateTerminalErrorStopGuardOptions {
  /** Skip signaling if the host already cancelled or the process already exited. */
  isDone: () => boolean;
  killGraceMs?: number;
  onSignal?: (signal: 'SIGTERM' | 'SIGKILL', graceMs: number) => void;
  signal: (signal: 'SIGTERM' | 'SIGKILL') => void;
  stopGraceMs?: number;
}

/**
 * Bound how long a spawned agent process may linger after emitting a terminal
 * `error` event (e.g. quota exhaustion while a background shell task keeps
 * Claude Code alive emitting `keep_alive` frames).
 *
 * Gives the process a short grace window to exit on its own, then sends
 * `SIGTERM` followed by `SIGKILL` if it still has not exited.
 */
export const createTerminalErrorStopGuard = (
  options: CreateTerminalErrorStopGuardOptions,
): TerminalErrorStopGuard => {
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let triggered = false;

  const clear = () => {
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = undefined;
    }
    if (killTimer) {
      clearTimeout(killTimer);
      killTimer = undefined;
    }
  };

  const schedule = () => {
    if (stopTimer || killTimer || options.isDone()) return;
    const stopGraceMs =
      options.stopGraceMs ??
      readPositiveMs(
        'LOBE_HETERO_TERMINAL_ERROR_STOP_GRACE_MS',
        DEFAULT_TERMINAL_ERROR_STOP_GRACE_MS,
      );
    const killGraceMs =
      options.killGraceMs ??
      readPositiveMs(
        'LOBE_HETERO_TERMINAL_ERROR_KILL_GRACE_MS',
        DEFAULT_TERMINAL_ERROR_KILL_GRACE_MS,
      );

    stopTimer = setTimeout(() => {
      stopTimer = undefined;
      if (options.isDone()) return;
      triggered = true;
      options.onSignal?.('SIGTERM', stopGraceMs);
      options.signal('SIGTERM');

      killTimer = setTimeout(() => {
        killTimer = undefined;
        if (options.isDone()) return;
        options.onSignal?.('SIGKILL', killGraceMs);
        options.signal('SIGKILL');
      }, killGraceMs);
      killTimer.unref?.();
    }, stopGraceMs);
    stopTimer.unref?.();
  };

  return {
    clear,
    schedule,
    get triggered() {
      return triggered;
    },
  };
};
