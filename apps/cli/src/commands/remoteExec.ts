import type { Command } from 'commander';

import { resolveToken } from '../auth/resolveToken';
import { runRemoteDeviceExec } from '../device/execRelay';
import { resolveExecToken } from '../device/execToken';
import { describeDeviceGatewayFailure, resolveCliDeviceGateway } from '../device/gatewayEndpoint';
import { resolveLoopExec } from '../device/loopExec';
import { log } from '../utils/logger';

export interface RemoteExecCliOptions {
  cwd?: string;
  env: string[];
  gateway?: string;
  gatewayEngine?: string;
  tty?: boolean;
  workspace?: string;
}

/**
 * Registers the shared remote-execution flags (`--cwd`, `-e/--env`, `-t/--tty`,
 * `--no-tty`, `--gateway`, `--workspace`) on a Commander subcommand.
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
    .option('--gateway <url>', 'Device gateway URL override')
    .option('--gateway-engine <engine>', 'Device gateway engine (legacy or go-v1)')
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
  argv: string[];
  cwd?: string;
  deviceId: string;
  env: Record<string, string>;
  gateway?: string;
  gatewayEngine?: string;
  /** Called once the device has answered, i.e. the id reached a live machine. */
  onConnected?: () => void;
  tty?: boolean;
  workspaceId?: string;
}): Promise<void> {
  const auth = await resolveToken({});
  const loop = await resolveLoopExec(auth, params);
  const gw = loop
    ? { ok: true as const, endpoint: { url: loop.gatewayUrl } }
    : await resolveCliDeviceGateway({
        override: params.gateway,
        serverUrl: auth.serverUrl,
      });
  if (!gw.ok) {
    const failure = describeDeviceGatewayFailure(gw, auth.serverUrl);
    log.error(failure.detail);
    if (failure.fix) log.error(failure.fix);
    process.exit(1);
    return;
  }

  // A workspace exec needs a token the server binds to this device after
  // checking the caller may operate it (see `resolveExecToken`).
  let execToken: string;
  try {
    execToken = loop
      ? await loop.getToken()
      : await resolveExecToken(
          auth,
          { deviceId: params.deviceId, workspaceId: params.workspaceId },
          // Shown to the device's managers if the caller has to ask for exec.
          { command: params.argv.join(' ') },
        );
  } catch (err) {
    log.error(`Could not get an exec token for this device: ${(err as Error).message}`);
    process.exit(1);
    return;
  }

  try {
    const code = await runRemoteDeviceExec({
      argv: params.argv,
      cwd: params.cwd,
      deviceId: params.deviceId,
      env: params.env,
      gatewayUrl: gw.endpoint.url,
      onConnected: params.onConnected,
      token: execToken,
      tty: params.tty,
      workspaceId: params.workspaceId,
    });
    process.exit(code);
  } catch (err) {
    log.error((err as Error).message);
    process.exit(1);
  }
}
