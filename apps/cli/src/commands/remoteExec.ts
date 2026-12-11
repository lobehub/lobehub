import type { Command } from 'commander';
import { decodeJwt } from 'jose';

import { resolveToken } from '../auth/resolveToken';
import { runRemoteDeviceExec } from '../device/execRelay';
import { describeDeviceGatewayFailure, resolveCliDeviceGateway } from '../device/gatewayEndpoint';
import { mintWorkspaceConnectToken } from '../device/register';
import { log } from '../utils/logger';

export interface RemoteExecCliOptions {
  cwd?: string;
  env: string[];
  gateway?: string;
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

/** Whether `token` is a JWT whose `workspace_id` claim already names `workspaceId`. */
function carriesWorkspaceClaim(token: string, workspaceId: string): boolean {
  try {
    return decodeJwt(token).workspace_id === workspaceId;
  } catch {
    return false;
  }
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
  /** Called once the device has answered, i.e. the id reached a live machine. */
  onConnected?: () => void;
  tty?: boolean;
  workspaceId?: string;
}): Promise<void> {
  const auth = await resolveToken({});
  const gw = await resolveCliDeviceGateway({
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

  // The gateway routes a workspace exec to the `workspace:<id>` principal only
  // when the token's signed `workspace_id` claim matches the requested
  // workspace. A personal login token (`lh login`, API key) has no such claim,
  // so exchange it for a workspace token first — the same exchange
  // `lh connect --workspace` uses. A token that already carries the claim
  // (e.g. a workspace `LOBEHUB_JWT`) is used as-is.
  let execToken = auth.token;
  if (params.workspaceId && !carriesWorkspaceClaim(auth.token, params.workspaceId)) {
    try {
      execToken = (await mintWorkspaceConnectToken(auth, params.workspaceId)).token;
    } catch (err) {
      log.error(`Could not get a workspace token for remote exec: ${(err as Error).message}`);
      process.exit(1);
      return;
    }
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
