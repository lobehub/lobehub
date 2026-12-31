import type { Command } from 'commander';

import { resolveToken } from '../auth/resolveToken';
import { resolveCachedDeviceTarget, warmDeviceTargetCache } from '../device/cachedTarget';
import {
  DEFAULT_AGENT_REMOTE_EXEC_TIMEOUT_SEC,
  parseRemoteExecTimeoutMs,
} from '../device/execTimeout';
import { requestHandCredentials } from '../device/handCredentials';
import { pooledRunRemoteDeviceExec } from '../device/rbepPool';
import { log } from '../utils/logger';

export interface RemoteExecCliOptions {
  agentFiles?: boolean;
  cwd?: string;
  env: string[];
  gateway?: string;
  timeout?: string;
  tty?: boolean;
  workspace?: string;
}

const SHELL_OPERATOR_PATTERN = /[|&;<>`\n]|\$\(/;
const EXPLICIT_PATH_PREFIX_PATTERN = /^(?:\/|\.\.?\/|~\/|[A-Za-z]:\\)/;

/**
 * Normalizes remote exec argv so passing a single quoted shell expression
 * (e.g. `lh device exec -- "echo a | wc -l"` or `"cd foo && npm test"`)
 * executes through `sh -c` instead of failing `execve` with `command not found`.
 * Multi-token argv (`["node", "test.mjs"]`), bare commands (`["hostname"]`),
 * and explicit executable paths containing spaces (`["/Applications/My App/cli"]`)
 * are passed through untouched.
 */
export function normalizeRemoteExecArgv(argv: string[]): string[] {
  if (argv.length !== 1) return argv;
  const raw = argv[0];
  const trimmed = raw.trim();
  if (!trimmed) return argv;
  if (SHELL_OPERATOR_PATTERN.test(trimmed)) {
    return ['sh', '-c', raw];
  }
  if (/\s/.test(trimmed) && !EXPLICIT_PATH_PREFIX_PATTERN.test(trimmed)) {
    return ['sh', '-c', raw];
  }
  return argv;
}

/**
 * Registers the shared remote-execution flags (`--cwd`, `-e/--env`, `-t/--tty`,
 * `--no-tty`, `--no-agent-files`, `--timeout`, `--gateway`, `--workspace`) on a
 * Commander subcommand.
 */
export function addRemoteExecOptions(cmd: Command, workspaceDescription: string): Command {
  return cmd
    .option('--cwd <dir>', 'Working directory on the remote device')
    .option(
      '-e, --env <KEY=VALUE>',
      'Set an environment variable for the command (repeatable)',
      (value: string, prev: string[]) => [...prev, value],
      [] as string[],
    )
    .option('-t, --tty', 'Allocate a pseudo-terminal')
    .option('--no-tty', 'Disable pseudo-terminal allocation')
    .option(
      '--no-agent-files',
      'Do not attach remote <device_agent_files> context to stderr (useful for scripted output)',
    )
    .option(
      '--timeout <seconds>',
      `Maximum command runtime in seconds (0 disables; defaults to ${DEFAULT_AGENT_REMOTE_EXEC_TIMEOUT_SEC}s for non-TTY agent runs)`,
    )
    .option('--gateway <url>', 'Device gateway URL override')
    .option('--workspace <id|slug>', workspaceDescription);
}

/**
 * Parses `--timeout <seconds>` into milliseconds (`undefined` when omitted,
 * `0` when explicitly disabled). On invalid input, logs an error, exits with
 * code 2, and returns `null`.
 */
export function parseTimeoutOption(raw?: string): number | undefined | null {
  if (raw === undefined) return undefined;
  const parsed = parseRemoteExecTimeoutMs(raw);
  if (parsed === null) {
    log.error(
      `Invalid --timeout value "${raw}" (expected a non-negative number of seconds, e.g. 60 or 0 to disable).`,
    );
    process.exit(2);
    return null;
  }
  return parsed;
}

/**
 * Parses repeatable `KEY=VALUE` `--env` entries. On invalid syntax, logs an
 * error, exits with code 2, and returns `null`.
 */
export function parseEnvEntries(entries: string[]): Record<string, string> | null {
  const envMap: Record<string, string> = {};
  for (const entry of entries) {
    const eq = entry.indexOf('=');
    if (eq <= 0) {
      log.error(`Invalid --env value "${entry}" (expected KEY=VALUE).`);
      process.exit(2);
      return null;
    }
    envMap[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return envMap;
}

/**
 * Resolves the caller's auth token and device gateway, runs a remote command on
 * `deviceId`, and exits with the remote command's exit code (or 1 on failure).
 */
export async function executeRemoteDeviceCommand(params: {
  agentFiles?: boolean;
  argv: string[];
  cwd?: string;
  deviceId: string;
  env: Record<string, string>;
  gateway?: string;
  /** Called once the device has answered, i.e. the id reached a live machine. */
  onConnected?: () => void;
  timeoutMs?: number;
  tty?: boolean;
  workspaceId?: string;
}): Promise<void> {
  const effectiveArgv = normalizeRemoteExecArgv(params.argv);
  const auth = await resolveToken({});
  const target = await resolveCachedDeviceTarget({
    auth,
    command: effectiveArgv.join(' '),
    deviceId: params.deviceId,
    gatewayOverride: params.gateway,
    workspaceId: params.workspaceId,
  });
  if (!target.ok) {
    log.error(target.detail);
    if (target.fix) log.error(target.fix);
    process.exit(1);
    return;
  }

  try {
    const credentialTicket = await requestHandCredentials(auth, params.deviceId);
    const code = await pooledRunRemoteDeviceExec({
      agentFiles: params.agentFiles,
      argv: effectiveArgv,
      ...(credentialTicket ? { credentialTicket } : {}),
      cwd: params.cwd,
      deviceId: params.deviceId,
      env: params.env,
      gatewayUrl: target.gatewayUrl,
      onConnected: params.onConnected,
      ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      token: target.token,
      tty: params.tty,
      workspaceId: params.workspaceId,
    });
    await warmDeviceTargetCache(target.cacheEntries);
    process.exit(code);
  } catch (err) {
    log.error((err as Error).message);
    process.exit(1);
  }
}
