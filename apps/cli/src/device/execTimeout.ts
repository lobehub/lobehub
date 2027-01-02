/** Standard POSIX `timeout(1)` exit code. */
export const REMOTE_EXEC_TIMEOUT_EXIT_CODE = 124;

/**
 * Default timeout (in seconds) for non-TTY `lh device exec` invocations inside
 * a LobeHub agent run (`LOBEHUB_OPERATION_ID` set). Strictly below Claude
 * Code's 120s Bash auto-background threshold so runaway remote commands (such
 * as an unfiltered `grep -r` over `node_modules`) fail fast and terminate
 * cleanly instead of turning into 10–30 minute background tasks.
 */
export const DEFAULT_AGENT_REMOTE_EXEC_TIMEOUT_SEC = 105;

/** Wait after sending SIGTERM before escalating to SIGKILL (exceeds ExecHost's 2s grace). */
export const DEFAULT_TIMEOUT_TERM_GRACE_MS = 2500;

/** Final local fallback after SIGKILL in case the relay never reports process exit. */
export const DEFAULT_TIMEOUT_HARD_CLOSE_MS = 1500;

/**
 * Parses a timeout value in seconds (`--timeout <seconds>` or env override)
 * into milliseconds.
 *
 * - `'0'` returns `0` (explicitly disables timeout).
 * - Positive finite numbers return rounded milliseconds (`>= 1`).
 * - Invalid values return `null`.
 */
export const parseRemoteExecTimeoutMs = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds === 0) return 0;
  return Math.max(1, Math.round(seconds * 1000));
};

/**
 * Resolves the effective command timeout in milliseconds (`undefined` = no timeout).
 *
 * Precedence:
 * 1. Explicit `--timeout` (`timeoutMs === 0` disables even inside agent runs).
 * 2. Interactive TTY (`useTty === true`) never times out by default.
 * 3. `LOBEHUB_DEVICE_EXEC_TIMEOUT_SEC` env override (`0` disables).
 * 4. Non-TTY agent runs (`LOBEHUB_OPERATION_ID` set) default to 105s.
 * 5. Standalone non-TTY CLI invocations have no default timeout.
 */
export const resolveEffectiveRemoteExecTimeoutMs = (options: {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  useTty: boolean;
}): number | undefined => {
  if (options.timeoutMs !== undefined) {
    return options.timeoutMs > 0 ? options.timeoutMs : undefined;
  }
  if (options.useTty) return undefined;

  const env = options.env ?? process.env;
  const envRaw = env.LOBEHUB_DEVICE_EXEC_TIMEOUT_SEC?.trim();
  if (envRaw !== undefined && envRaw !== '') {
    const parsed = parseRemoteExecTimeoutMs(envRaw);
    if (parsed !== null) {
      return parsed > 0 ? parsed : undefined;
    }
  }

  if (env.LOBEHUB_OPERATION_ID?.trim()) {
    return DEFAULT_AGENT_REMOTE_EXEC_TIMEOUT_SEC * 1000;
  }

  return undefined;
};

const formatDuration = (timeoutMs: number): string => {
  const seconds = timeoutMs / 1000;
  return Number.isInteger(seconds) ? `${seconds}s` : `${Number(seconds.toFixed(2))}s`;
};

export const formatRemoteExecTimeoutMessage = (timeoutMs: number): string =>
  `lh device exec timed out after ${formatDuration(timeoutMs)} and terminated the remote command. ` +
  `Re-run with --timeout <seconds> (or --timeout 0 to disable) for longer commands, ` +
  `prefer rg or git grep instead of unfiltered grep -r on large directories, ` +
  `or use 'lh device exec -- lh term new --name <name> -- <command>' for long-running processes.\n`;

export interface RemoteExecTimeoutController {
  clear: () => void;
  didTimeout: () => boolean;
}

export interface StartRemoteExecTimeoutOptions {
  hardCloseMs?: number;
  onForceClose: () => void;
  onSignal: (signal: 'KILL' | 'TERM') => void;
  onTimeoutMessage?: (message: string) => void;
  termGraceMs?: number;
  timeoutMs?: number;
}

/**
 * Enforces a wall-clock timeout on a remote exec stream: sends `TERM` to the
 * remote process group, escalates to `KILL` after `termGraceMs`, and finally
 * invokes `onForceClose` if the relay still has not settled.
 */
export const startRemoteExecTimeout = (
  options: StartRemoteExecTimeoutOptions,
): RemoteExecTimeoutController => {
  const { timeoutMs } = options;
  if (!timeoutMs || timeoutMs <= 0) {
    return {
      clear: () => {},
      didTimeout: () => false,
    };
  }

  const termGraceMs = options.termGraceMs ?? DEFAULT_TIMEOUT_TERM_GRACE_MS;
  const hardCloseMs = options.hardCloseMs ?? DEFAULT_TIMEOUT_HARD_CLOSE_MS;

  let timedOut = false;
  let cleared = false;
  let graceTimer: NodeJS.Timeout | undefined;
  let hardCloseTimer: NodeJS.Timeout | undefined;

  const mainTimer = setTimeout(() => {
    if (cleared) return;
    timedOut = true;
    options.onTimeoutMessage?.(formatRemoteExecTimeoutMessage(timeoutMs));
    options.onSignal('TERM');

    graceTimer = setTimeout(() => {
      if (cleared) return;
      options.onSignal('KILL');

      hardCloseTimer = setTimeout(() => {
        if (cleared) return;
        options.onForceClose();
      }, hardCloseMs);
      hardCloseTimer.unref?.();
    }, termGraceMs);
    graceTimer.unref?.();
  }, timeoutMs);
  mainTimer.unref?.();

  return {
    clear: () => {
      if (cleared) return;
      cleared = true;
      clearTimeout(mainTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (hardCloseTimer) clearTimeout(hardCloseTimer);
    },
    didTimeout: () => timedOut,
  };
};
