import type { Command } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../api/client';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { resolveToken } from '../auth/resolveToken';
import { runRemoteDeviceExec } from '../device/execRelay';
import { describeDeviceGatewayFailure, resolveCliDeviceGateway } from '../device/gatewayEndpoint';
import { confirm, outputJson, printTable, timeAgo } from '../utils/format';
import { log } from '../utils/logger';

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
        ...(hasWorkspaceRows ? [d.scope === 'workspace' ? 'workspace' : 'personal'] : []),
        d.online ? pc.green('online') : pc.dim('offline'),
        d.lastSeen ? timeAgo(d.lastSeen) : '',
      ]);

      printTable(rows, [
        'DEVICE ID',
        'HOSTNAME',
        'PLATFORM',
        ...(hasWorkspaceRows ? ['SCOPE'] : []),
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

  device
    .command('exec <deviceId> [command...]')
    .description('Run a command on a connected device')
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
    .option('--workspace <id|slug>', 'Reach the device through this workspace context')
    .action(
      async (
        deviceId: string,
        command: string[],
        options: {
          cwd?: string;
          env: string[];
          gateway?: string;
          tty?: boolean;
          workspace?: string;
        },
      ) => {
        const argv = command.length > 0 ? command : ['/bin/sh'];
        const envMap: Record<string, string> = {};
        for (const entry of options.env) {
          const eq = entry.indexOf('=');
          if (eq <= 0) {
            log.error(`Invalid --env value "${entry}" (expected KEY=VALUE).`);
            process.exit(2);
          }
          envMap[entry.slice(0, eq)] = entry.slice(eq + 1);
        }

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
        }

        const workspaceId = options.workspace
          ? await resolveWorkspaceRef(options.workspace)
          : undefined;

        try {
          const code = await runRemoteDeviceExec({
            argv,
            cwd: options.cwd,
            deviceId,
            env: envMap,
            gatewayUrl: gw.endpoint.url,
            token: auth.token,
            tty: options.tty,
            workspaceId,
          });
          process.exit(code);
        } catch (err) {
          log.error((err as Error).message);
          process.exit(1);
        }
      },
    );
}
