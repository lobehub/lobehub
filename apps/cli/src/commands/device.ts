import type { Command } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../api/client';
import { resolveWorkspaceId } from '../api/workspace';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { resolveToken } from '../auth/resolveToken';
import { createExecSocketBridge } from '../device/execBridge';
import { describeDeviceGatewayFailure, resolveCliDeviceGateway } from '../device/gatewayEndpoint';
import { confirm, outputJson, printTable, timeAgo } from '../utils/format';
import { log } from '../utils/logger';
import {
  addRemoteExecOptions,
  executeRemoteDeviceCommand,
  parseEnvEntries,
  type RemoteExecCliOptions,
} from './remoteExec';

/**
 * Whose machine a listed device is: `you` for the caller's own (every personal
 * row, and workspace rows they enrolled or shared), otherwise `member: <name>` for
 * the enrolling member. Workspace pools include colleagues' public devices, so without this
 * an agent reading the table cannot tell "my computer" from someone else's.
 */
export const deviceOwner = (d: {
  enroller?: { fullName?: string | null; username?: string | null } | null;
  ownedByCaller?: boolean;
  scope?: string;
}): string => {
  if (d.ownedByCaller ?? d.scope !== 'workspace') return 'you';
  // Prefixed so a member whose display name is "you" never reads as the caller.
  const name = d.enroller?.fullName || d.enroller?.username;
  return name ? `member: ${name}` : 'member';
};

export function registerDeviceCommand(program: Command) {
  const device = program.command('device').description('Manage connected devices');

  // ── list ──────────────────────────────────────────────

  device
    .command('list')
    .description('List all online devices')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .option('--workspace <id|slug>', "List the workspace's shared devices instead of personal ones")
    .action(async (options: { json?: string | boolean; workspace?: string }) => {
      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
      const all = await client.device.listDevices.query();

      // With a workspace context the server returns BOTH pools (personal +
      // workspace), each row tagged with `scope`. An explicit --workspace is a
      // filter request, so narrow to that workspace's pool; an ambient context
      // (LOBEHUB_WORKSPACE_ID env) keeps the union.
      const devices = options.workspace ? all.filter((d: any) => d.scope === 'workspace') : all;

      if (options.json !== undefined) {
        const fields = typeof options.json === 'string' ? options.json : undefined;
        outputJson(devices, fields);
        return;
      }

      if (devices.length === 0) {
        console.log('No online devices found.');
        console.log(pc.dim("Use 'lh connect' to connect this device."));
        return;
      }

      const hasWorkspaceRows = devices.some((d: any) => d.scope === 'workspace');
      const rows = devices.map((d: any) => [
        d.deviceId || '',
        d.hostname || '',
        d.platform || '',
        ...(hasWorkspaceRows
          ? [d.scope === 'workspace' ? 'workspace' : 'personal', deviceOwner(d)]
          : []),
        d.online ? pc.green('online') : pc.dim('offline'),
        d.lastSeen ? timeAgo(d.lastSeen) : '',
      ]);

      printTable(rows, [
        'DEVICE ID',
        'HOSTNAME',
        'PLATFORM',
        ...(hasWorkspaceRows ? ['SCOPE', 'OWNER'] : []),
        'STATUS',
        'CONNECTED',
      ]);
    });

  // ── info ──────────────────────────────────────────────

  device
    .command('info <deviceId>')
    .description('Show system info of a specific device')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .option('--workspace <id|slug>', 'Reach the device through this workspace context')
    .action(async (deviceId: string, options: { json?: string | boolean; workspace?: string }) => {
      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
      const info = await client.device.getDeviceSystemInfo.query({ deviceId });

      if (!info) {
        log.error(`Device "${deviceId}" is not reachable or does not exist.`);
        process.exit(1);
        return;
      }

      if (options.json !== undefined) {
        const fields = typeof options.json === 'string' ? options.json : undefined;
        outputJson(info, fields);
        return;
      }

      console.log(pc.bold('Device System Info'));
      console.log(`  Architecture       : ${info.arch}`);
      console.log(`  Working Directory  : ${info.workingDirectory}`);
      console.log(`  Home               : ${info.homePath}`);
      console.log(`  Desktop            : ${info.desktopPath}`);
      console.log(`  Documents          : ${info.documentsPath}`);
      console.log(`  Downloads          : ${info.downloadsPath}`);
      console.log(`  Music              : ${info.musicPath}`);
      console.log(`  Pictures           : ${info.picturesPath}`);
      console.log(`  Videos             : ${info.videosPath}`);
    });

  // ── delete ────────────────────────────────────────────

  device
    .command('delete <deviceId...>')
    .alias('remove')
    .description('Remove one or more devices from your account')
    .option('--yes', 'Skip confirmation prompt')
    .option(
      '--workspace <id|slug>',
      'Remove devices from this workspace pool (owner/enroller only)',
    )
    .action(async (deviceIds: string[], options: { workspace?: string; yes?: boolean }) => {
      if (!options.yes) {
        const label =
          deviceIds.length === 1 ? `device "${deviceIds[0]}"` : `${deviceIds.length} devices`;
        const confirmed = await confirm(`Are you sure you want to remove ${label}?`);
        if (!confirmed) {
          console.log('Cancelled.');
          return;
        }
      }

      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));

      // Resolve each device's scope first: workspace devices are owner-gated and
      // live in a separate pool, so they need `removeWorkspaceDevice`, not the
      // personal `removeDevice`. Routing blindly through the personal path would
      // no-op on a workspace device yet still print success. `listDevices`
      // already returns both pools (only when a workspace context is set).
      const devices = await client.device.listDevices.query();
      // With --workspace the caller asked to act on the WORKSPACE pool only.
      // `listDevices` returns the personal+workspace union, so without this
      // filter an id that names a personal device would silently delete the
      // personal registration instead. Mirrors the `list` command's filter.
      const candidates = options.workspace
        ? devices.filter((d: any) => d.scope === 'workspace')
        : devices;
      const byId = new Map<string, any>(candidates.map((d: any) => [d.deviceId, d]));

      let failed = 0;
      for (const deviceId of deviceIds) {
        const device = byId.get(deviceId);
        if (!device) {
          failed += 1;
          log.error(
            `Device "${deviceId}" was not found. Run 'lh device list' to see available devices.`,
          );
          continue;
        }
        try {
          if (device.scope === 'workspace') {
            await client.device.removeWorkspaceDevice.mutate({ deviceId });
          } else {
            await client.device.removeDevice.mutate({ deviceId });
          }
          console.log(`${pc.green('✓')} Removed device ${pc.bold(deviceId)}`);
        } catch (e) {
          failed += 1;
          log.error(`Failed to remove "${deviceId}": ${(e as Error).message}`);
        }
      }

      if (failed > 0) process.exit(1);
    });

  // ── status ────────────────────────────────────────────

  device
    .command('status')
    .description('Show device connection overview')
    .option('--json', 'Output JSON')
    .option('--workspace <id|slug>', 'Report against this workspace context')
    .action(async (options: { json?: boolean; workspace?: string }) => {
      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
      const status = await client.device.status.query();

      if (options.json) {
        outputJson(status);
        return;
      }

      console.log(pc.bold('Device Status'));
      console.log(`  Online   : ${status.online ? pc.green('yes') : pc.dim('no')}`);
      console.log(`  Devices  : ${status.deviceCount}`);
    });

  // ── exec ──────────────────────────────────────────────

  addRemoteExecOptions(
    device
      .command('exec <deviceId> [command...]')
      .description('Run a command on a connected device'),
    'Reach the device through this workspace context',
  ).action(async (deviceId: string, command: string[], options: RemoteExecCliOptions) => {
    const env = parseEnvEntries(options.env);
    if (!env) return;

    const workspaceId = resolveWorkspaceId(await resolveWorkspaceRef(options.workspace));

    await executeRemoteDeviceCommand({
      argv: command,
      cwd: options.cwd,
      deviceId,
      env,
      gateway: options.gateway,
      tty: options.tty,
      workspaceId,
    });
  });

  // ── bridge (hidden sidecar plumbing for Unix-socket RBEP clients) ──

  device
    .command('bridge <deviceId>', { hidden: true })
    .description('Expose a connected device over a local Unix domain socket')
    .requiredOption(
      '--socket <path>',
      'Unix domain socket path to listen on (e.g. /run/lh/lh.sock)',
    )
    .option('--gateway <url>', 'Device gateway URL override')
    .option('--workspace <id|slug>', 'Reach the device through this workspace context')
    .action(
      async (
        deviceId: string,
        options: { gateway?: string; socket: string; workspace?: string },
      ) => {
        const auth = await resolveToken({});
        const gw = await resolveCliDeviceGateway({
          override: options.gateway,
          serverUrl: auth.serverUrl,
        });
        if (!gw.ok) {
          const failure = describeDeviceGatewayFailure(gw, auth.serverUrl);
          log.error(failure.detail);
          if (failure.fix) log.error(failure.fix);
          process.exit(1);
          return;
        }

        const workspaceId = resolveWorkspaceId(await resolveWorkspaceRef(options.workspace));
        const bridge = await createExecSocketBridge({
          deviceId,
          gatewayUrl: gw.endpoint.url,
          logger: {
            error: (msg) => log.error(msg),
            info: (msg) => log.info(msg),
          },
          socketPath: options.socket,
          token: auth.token,
          workspaceId,
        });

        await new Promise<void>((resolve) => {
          const shutdown = () => {
            process.off('SIGINT', shutdown);
            process.off('SIGTERM', shutdown);
            void bridge.close().finally(resolve);
          };
          process.on('SIGINT', shutdown);
          process.on('SIGTERM', shutdown);
        });
      },
    );
}
