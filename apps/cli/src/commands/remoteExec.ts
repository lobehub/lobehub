import type { Command } from 'commander';

import { resolveToken } from '../auth/resolveToken';
import { resolveCachedDeviceTarget, warmDeviceTargetCache } from '../device/cachedTarget';
import { runRemoteDeviceExec } from '../device/execRelay';
import { resolveExecRunContext } from '../device/execRunContext';
import { resolveExecToken } from '../device/execToken';
import { describeDeviceGatewayFailure, resolveCliDeviceGateway } from '../device/gatewayEndpoint';
import { pooledRunRemoteDeviceExec } from '../device/rbepPool';
import { log } from '../utils/logger';

export interface RemoteExecCliOptions {
  agentFiles?: boolean;
  cwd?: string;
  env: string[];
  gateway?: string;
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
 * `--no-tty`, `--no-agent-files`, `--gateway`, `--workspace`) on a Commander subcommand.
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
    .option('--gateway <url>', 'Device gateway URL override')
    .option('--workspace <id|slug>', workspaceDescription);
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
  tty?: boolean;
  workspaceId?: string;
}): Promise<void> {
  const effectiveArgv = normalizeRemoteExecArgv(params.argv);
  const auth = await resolveToken({});
  let ordinaryEnv = params.env;
  let ordinaryWorkspaceId = params.workspaceId;
  try {
    const runContext = await resolveExecRunContext({
      auth,
      command: effectiveArgv.join(' '),
      deviceId: params.deviceId,
      env: params.env,
      gatewayOverride: params.gateway,
      workspaceId: params.workspaceId,
    });
    if (runContext?.mode === 'delegated') {
      // Experimental agent-run delegation does not pool by user identity or
      // reuse an exec ticket across runs. Ordinary exec stays unchanged.
      const gateway = await resolveCliDeviceGateway({
        ignoreManualUrl: true,
        serverUrl: auth.serverUrl,
      });
      if (!gateway.ok)
        throw new Error(describeDeviceGatewayFailure(gateway, auth.serverUrl).detail);
      const token = await resolveExecToken(
        auth,
        {
          deviceId: params.deviceId,
          engine: gateway.endpoint.engine,
          workspaceId: runContext.workspaceId,
        },
        { allowLegacyFallback: false, command: effectiveArgv.join(' ') },
      );
      const code = await runRemoteDeviceExec({
        agentFiles: params.agentFiles,
        argv: effectiveArgv,
        cwd: params.cwd,
        deviceId: params.deviceId,
        env: runContext.env,
        gatewayUrl: gateway.endpoint.url,
        onConnected: params.onConnected,
        token,
        tty: params.tty,
        workspaceId: runContext.workspaceId,
      });
      process.exit(code);
      return;
    }
    // An older application server has no context-mint procedure. Preserve the
    // exact ordinary gateway/cache/approval path, but do not pass a credential
    // to the local shell or let its nested lh borrow the device login.
    if (runContext?.mode === 'local-only') {
      ordinaryEnv = runContext.env;
      ordinaryWorkspaceId = runContext.workspaceId;
    }
  } catch (err) {
    log.error((err as Error).message);
    process.exit(1);
    return;
  }

  const target = await resolveCachedDeviceTarget({
    auth,
    command: effectiveArgv.join(' '),
    deviceId: params.deviceId,
    gatewayOverride: params.gateway,
    workspaceId: ordinaryWorkspaceId,
  });
  if (!target.ok) {
    log.error(target.detail);
    if (target.fix) log.error(target.fix);
    process.exit(1);
    return;
  }

  try {
    const code = await pooledRunRemoteDeviceExec({
      agentFiles: params.agentFiles,
      argv: effectiveArgv,
      cwd: params.cwd,
      deviceId: params.deviceId,
      env: ordinaryEnv,
      gatewayUrl: target.gatewayUrl,
      onConnected: params.onConnected,
      token: target.token,
      tty: params.tty,
      workspaceId: ordinaryWorkspaceId,
    });
    await warmDeviceTargetCache(target.cacheEntries);
    process.exit(code);
  } catch (err) {
    log.error((err as Error).message);
    process.exit(1);
  }
}
