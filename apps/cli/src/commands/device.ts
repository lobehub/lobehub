import net from 'node:net';

import { redeemOwnHandExecEnv } from '@lobechat/device-control/run-credentials';
import type { ExecSessionOpenMessage } from '@lobechat/device-gateway-client';
import type { Command } from 'commander';
import pc from 'picocolors';
import { z } from 'zod';

import { getTrpcClient } from '../api/client';
import { cliFetch } from '../api/fetch';
import { resolveWorkspaceId } from '../api/workspace';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { resolveToken } from '../auth/resolveToken';
import { resolveCachedDeviceTarget, warmDeviceTargetCache } from '../device/cachedTarget';
import { renderAgentFiles, resolveAgentFilesSessionKey } from '../device/execAgentFiles';
import {
  createExecSocketBridge,
  createExecTcpBridge,
  type ExecBridgeRelaySource,
  runExecStdioBridge,
} from '../device/execBridge';
import { handleExecSessionOpen } from '../device/execRelay';
import { resolveExecToken } from '../device/execToken';
import { describeDeviceGatewayFailure, resolveCliDeviceGateway } from '../device/gatewayEndpoint';
import {
  getPoolHomeDir,
  getPoolStatus,
  pooledRemoteDeviceContext,
  RbepPoolHost,
  stopPoolHost,
} from '../device/rbepPool';
import {
  clearSessionDevice,
  isDeviceIdOmitted,
  readSessionDevice,
  writeSessionDevice,
} from '../device/sessionDevice';
import { cliVersion } from '../pkg';
import { registerCommandWithAliases } from '../utils/commandAlias';
import { confirm, outputJson, printTable, timeAgo } from '../utils/format';
import { log } from '../utils/logger';
import { setPtyModulePath } from '../utils/pty';
import { runWithSignalAbort } from '../utils/signals';
import { registerDeviceFsCommands } from './deviceFs';
import { registerDeviceGrantCommands } from './deviceGrant';
import { registerDeviceSecretCommand } from './deviceSecret';
import { registerDeviceWakeCommand } from './deviceWake';
import {
  addRemoteExecOptions,
  executeRemoteDeviceCommand,
  parseEnvEntries,
  parseTimeoutOption,
  type RemoteExecCliOptions,
} from './remoteExec';

/**
 * Whose machine a listed device is: `workspace` for workspace-owned assets
 * (managed workspace cloud devices), `you` for the caller's own (every personal
 * row, and workspace rows they enrolled or shared), otherwise `member: <name>` for
 * the enrolling member. Workspace pools include colleagues' public devices, so without this
 * an agent reading the table cannot tell "my computer" from someone else's.
 */
export const deviceOwner = (d: {
  enroller?: { fullName?: string | null; username?: string | null } | null;
  ownedByCaller?: boolean;
  ownerType?: string | null;
  scope?: string;
}): string => {
  if (d.ownerType === 'workspace') return 'workspace';
  if (d.ownedByCaller ?? d.scope !== 'workspace') return 'you';
  // Prefixed so a member whose display name is "you" never reads as the caller.
  const name = d.enroller?.fullName || d.enroller?.username;
  return name ? `member: ${name}` : 'member';
};

/**
 * Deduplicate `device.listDevices` rows for CLI output when a canonical single-connection
 * device appears in both `personal` and `workspace` projections under an ambient workspace
 * context. Distinct device IDs (including pre-migration shadow rows) remain separate.
 */
export const dedupeCliDevices = <
  T extends {
    deviceId: string;
    online?: boolean;
    ownedByCaller?: boolean;
    scope?: string;
    visibility?: string | null;
  },
>(
  all: T[],
  options: { workspaceOnly?: boolean } = {},
): Array<T & { dualScope?: boolean }> => {
  if (options.workspaceOnly) {
    return all.filter((d) => d.scope === 'workspace');
  }
  const merged = new Map<string, T & { dualScope?: boolean }>();
  for (const item of all) {
    const existing = merged.get(item.deviceId);
    if (!existing) {
      merged.set(item.deviceId, { ...item });
      continue;
    }
    const workspaceRow = item.scope === 'workspace' ? item : existing;
    const personalRow = item.scope === 'personal' ? item : existing;
    merged.set(item.deviceId, {
      ...personalRow,
      ...workspaceRow,
      dualScope: existing.scope !== item.scope ? true : existing.dualScope,
      online: Boolean(existing.online || item.online),
      ownedByCaller: Boolean(existing.ownedByCaller || item.ownedByCaller),
    });
  }
  return [...merged.values()];
};

const formatDeviceScope = (d: {
  dualScope?: boolean;
  scope?: string;
  visibility?: string | null;
}): string => {
  const vis = d.visibility ? `(${d.visibility})` : '';
  if (d.dualScope) return `personal + workspace${vis}`;
  if (d.scope === 'workspace') return `workspace${vis}`;
  return 'personal';
};

/** The argv the program was parsed from (Commander keeps it, untyped, on the root). */
const rawArgsOf = (cmd: Command): string[] => {
  let root = cmd;
  while (root.parent) root = root.parent;
  return (root as Command & { rawArgs?: string[] }).rawArgs ?? process.argv;
};

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
};

const listenAddressSchema = z.object({
  host: z
    .string()
    .min(1)
    .refine((h) => net.isIP(h) !== 0 || /^[a-z0-9.-]+$/i.test(h)),
  port: z.coerce.number().int().min(1).max(65535),
});

/**
 * Parses a `--listen <host:port>` value (e.g. `0.0.0.0:7788`, `:7788`, `[::]:7788`, `localhost:7788`).
 * Returns `null` when the syntax, host, or port number is invalid.
 */
export function parseListenAddress(raw: string): { host: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  const authority = trimmed.startsWith(':') ? `0.0.0.0${trimmed}` : trimmed;
  if (/[/\\?#@]/.test(authority)) return null;

  let url: URL;
  try {
    url = new URL(`http://${authority}`);
  } catch {
    return null;
  }

  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    return null;
  }

  // `http:` elides default port 80 in `url.port`, so recover explicit `:80`.
  const portStr = url.port || (authority.endsWith(':80') ? '80' : '');
  if (!portStr) return null;

  const host =
    url.hostname.startsWith('[') && url.hostname.endsWith(']')
      ? url.hostname.slice(1, -1)
      : url.hostname;

  const parsed = listenAddressSchema.safeParse({ host, port: portStr });
  return parsed.success ? parsed.data : null;
}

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
      // (LOBEHUB_WORKSPACE_ID env) keeps the union while deduplicating any
      // canonical device that appears under both scopes.
      const devices = dedupeCliDevices(all, { workspaceOnly: Boolean(options.workspace) });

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
        d.friendlyName || '-',
        d.hostname || '',
        d.platform || '',
        ...(hasWorkspaceRows ? [formatDeviceScope(d), deviceOwner(d)] : []),
        d.online ? pc.green('online') : pc.dim('offline'),
        d.lastSeen ? timeAgo(d.lastSeen) : '',
      ]);

      printTable(rows, [
        'DEVICE ID',
        'NAME',
        'HOSTNAME',
        'PLATFORM',
        ...(hasWorkspaceRows ? ['SCOPE', 'OWNER'] : []),
        'STATUS',
        'CONNECTED',
      ]);
    });

  // ── view ──────────────────────────────────────────────

  registerCommandWithAliases(
    device,
    'view <deviceId>',
    (cmd) =>
      cmd
        .description('Show system info of a specific device')
        .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
        .option('--workspace <id|slug>', 'Reach the device through this workspace context')
        .action(
          async (deviceId: string, options: { json?: string | boolean; workspace?: string }) => {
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
          },
        ),
    [{ nameAndArgs: 'info <deviceId>' }],
  );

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
      .command('exec [deviceId] [command...]')
      .description(
        'Run a command on a connected device. The device is remembered for this conversation, so later calls can drop the id: `lh device exec -- <command>`',
      ),
    'Reach the device through this workspace context',
  ).action(
    async (
      deviceIdArg: string | undefined,
      commandArg: string[],
      options: RemoteExecCliOptions,
      cmd: Command,
    ) => {
      const env = parseEnvEntries(options.env);
      if (!env) return;
      const timeoutMs = parseTimeoutOption(options.timeout);
      if (timeoutMs === null) return;

      // `lh device exec -- ls`: Commander reads `ls` as the device id, so tell
      // the two shapes apart from the raw argv.
      const omitted = isDeviceIdOmitted(rawArgsOf(cmd));
      const command = omitted && deviceIdArg ? [deviceIdArg, ...commandArg] : commandArg;
      const session = readSessionDevice();
      const deviceId = omitted ? session?.deviceId : deviceIdArg;
      if (!deviceId) {
        log.error(
          'No device for this conversation yet. Name one once: `lh device exec <deviceId> -- <command>` (ids from `lh device list`), or set it with `lh device use <deviceId>`.',
        );
        process.exit(2);
        return;
      }

      const sameAsSession = session?.deviceId === deviceId;
      const effectiveCwd = options.cwd ?? (sameAsSession ? session?.cwd : undefined);
      const envTicket = sameAsSession ? session?.envTicket : undefined;
      const explicitWorkspace =
        options.workspace ?? (sameAsSession ? session?.workspaceId : undefined);
      const workspaceId = resolveWorkspaceId(await resolveWorkspaceRef(explicitWorkspace));

      await executeRemoteDeviceCommand({
        agentFiles: options.agentFiles,
        argv: command,
        cwd: effectiveCwd,
        deviceId,
        env,
        ...(envTicket ? { envTicket } : {}),
        gateway: options.gateway,
        // Remember only a device that answered, so a mistyped id never sticks.
        // Switching devices remembers an explicit --cwd / --workspace; staying on the
        // same device preserves any previously set default cwd unless updated via `device use`.
        onConnected: omitted
          ? undefined
          : () =>
              writeSessionDevice(deviceId, {
                ...(!sameAsSession && options.cwd !== undefined ? { cwd: options.cwd } : {}),
                ...(options.workspace !== undefined ? { workspaceId: workspaceId ?? '' } : {}),
              }),
        tty: options.tty,
        timeoutMs,
        workspaceId,
      });
    },
  );

  registerDeviceFsCommands(device);
  registerDeviceSecretCommand(device);
  registerDeviceWakeCommand(device);
  registerDeviceGrantCommands(device);

  // ── use ───────────────────────────────────────────────

  device
    .command('use [deviceId]')
    .description(
      'Set the default device and optional working directory `lh device exec|read|edit|write|cp` use for this conversation (no args: show current)',
    )
    .option('--cwd <dir>', 'Set the default remote working directory (empty string clears it)')
    .option('--workspace <id|slug>', 'Set the workspace pool for this device')
    .option('--clear', 'Forget the device and working directory for this conversation')
    .option('--json', 'Output JSON')
    .action(
      async (
        deviceId: string | undefined,
        options: { clear?: boolean; cwd?: string; json?: boolean; workspace?: string },
      ) => {
        if (options.clear) {
          clearSessionDevice();
          if (options.json) outputJson({ cwd: null, deviceId: null, workspaceId: null });
          else log.info('Cleared the device for this conversation.');
          return;
        }

        const existing = readSessionDevice();
        const targetDeviceId = deviceId ?? existing?.deviceId;
        if ((options.cwd !== undefined || options.workspace !== undefined) && !targetDeviceId) {
          log.error(
            'No device set for this conversation yet. Pass `<deviceId>` alongside `--cwd` or `--workspace`.',
          );
          process.exit(2);
          return;
        }

        if (
          targetDeviceId &&
          (deviceId || options.cwd !== undefined || options.workspace !== undefined)
        ) {
          const workspaceId =
            options.workspace !== undefined
              ? (resolveWorkspaceId(await resolveWorkspaceRef(options.workspace)) ?? '')
              : undefined;
          writeSessionDevice(targetDeviceId, {
            ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
            ...(workspaceId !== undefined ? { workspaceId } : {}),
          });
        }

        const current = readSessionDevice();
        if (options.json) {
          outputJson({
            cwd: current?.cwd ?? null,
            deviceId: current?.deviceId ?? null,
            workspaceId: current?.workspaceId ?? null,
          });
          return;
        }
        if (!current) {
          console.log(pc.dim('No device set for this conversation.'));
          return;
        }
        console.log(current.cwd ? `${current.deviceId} (${current.cwd})` : current.deviceId);
      },
    );

  // ── exec-serve (hidden: the desktop app hands it one exec session) ──

  device
    .command('exec-serve', { hidden: true })
    .description(
      'Serve one relayed exec session for the desktop app: reads `{ gatewayUrl, request }` (an `exec_session_open` frame) as JSON on stdin',
    )
    .action(async () => {
      // The desktop app runs this through its own binary in Node mode; the
      // commands served here must not inherit that, or an Electron app they
      // launch would start as plain Node.
      delete process.env.ELECTRON_RUN_AS_NODE;

      let input: {
        accessToken?: unknown;
        gatewayUrl?: unknown;
        ptyModulePath?: unknown;
        request?: ExecSessionOpenMessage;
        serverUrl?: unknown;
      };
      try {
        input = JSON.parse(await readStdin());
      } catch (error) {
        log.error(`exec-serve: invalid JSON on stdin: ${(error as Error).message}`);
        process.exit(2);
        return;
      }

      const { accessToken, gatewayUrl, request, serverUrl } = input;
      if (typeof gatewayUrl !== 'string' || request?.type !== 'exec_session_open') {
        log.error(
          'exec-serve: expected `{ gatewayUrl, request: { type: "exec_session_open", … } }`',
        );
        process.exit(2);
        return;
      }

      if (typeof input.ptyModulePath === 'string') setPtyModulePath(input.ptyModulePath);

      const redeemRunEnv =
        typeof serverUrl === 'string' && serverUrl && typeof accessToken === 'string' && accessToken
          ? (ticket: string) =>
              redeemOwnHandExecEnv({ fetch: cliFetch, serverUrl, ticket, token: accessToken })
          : undefined;

      await handleExecSessionOpen(
        gatewayUrl,
        request,
        {
          error: (msg) => log.error(msg),
          info: (msg) => log.info(msg),
        },
        ...(redeemRunEnv ? [{ redeemRunEnv }] : []),
      );
      process.exit(0);
    });

  // ── bridge (hidden sidecar plumbing for Unix-socket / TCP / stdio RBEP clients) ──

  device
    .command('bridge [deviceId]', { hidden: true })
    .description(
      'Expose a connected device over a local Unix domain socket, TCP listener, or stdin/stdout',
    )
    .option('--socket <path>', 'Unix domain socket path to listen on (e.g. /run/lh/lh.sock)')
    .option('--listen <host:port>', 'TCP host:port to listen on (e.g. 0.0.0.0:7788 or :7788)')
    .option('--stdio', 'Bridge a single RBEP session directly over stdin/stdout')
    .option('--gateway <url>', 'Device gateway URL override')
    .option('--workspace <id|slug>', 'Reach the device through this workspace context')
    .option(
      '--relay-url <url>',
      'Pre-issued ExecRelayDO WebSocket or HTTPS URL (or LH_BRIDGE_RELAY_URL)',
    )
    .option(
      '--client-token <token>',
      'Pre-issued ExecRelayDO client bearer token (or LH_BRIDGE_CLIENT_TOKEN)',
    )
    .option(
      '--session-token <token>',
      'Pre-issued RBEP session token hex (or LH_BRIDGE_SESSION_TOKEN)',
    )
    .action(
      async (
        deviceId: string | undefined,
        options: {
          clientToken?: string;
          gateway?: string;
          listen?: string;
          relayUrl?: string;
          sessionToken?: string;
          socket?: string;
          stdio?: boolean;
          workspace?: string;
        },
      ) => {
        const modes = [
          options.socket ? '--socket' : null,
          options.stdio ? '--stdio' : null,
          options.listen ? '--listen' : null,
        ].filter((m): m is string => Boolean(m));

        if (modes.length === 0) {
          log.error('Specify one of --socket <path>, --stdio, or --listen <host:port>.');
          process.exit(2);
          return;
        }
        if (modes.length > 1) {
          log.error(
            `${modes.join(' and ')} cannot be used together. Specify only one transport mode.`,
          );
          process.exit(2);
          return;
        }

        let listenAddr: { host: string; port: number } | undefined;
        if (options.listen) {
          const parsed = parseListenAddress(options.listen);
          if (!parsed) {
            log.error(
              `Invalid --listen address "${options.listen}". Expected <host:port> (e.g. 0.0.0.0:7788, :7788, or [::]:7788).`,
            );
            process.exit(2);
            return;
          }
          listenAddr = parsed;
        }

        const relayUrl = options.relayUrl || process.env.LH_BRIDGE_RELAY_URL;
        const clientToken = options.clientToken || process.env.LH_BRIDGE_CLIENT_TOKEN;
        const sessionToken = options.sessionToken || process.env.LH_BRIDGE_SESSION_TOKEN;
        const hasAnyDirect = Boolean(relayUrl || clientToken || sessionToken);
        const hasAllDirect = Boolean(relayUrl && clientToken && sessionToken);

        if (hasAnyDirect && !hasAllDirect) {
          log.error(
            'Pre-issued relay mode requires --relay-url (LH_BRIDGE_RELAY_URL), --client-token (LH_BRIDGE_CLIENT_TOKEN), and --session-token (LH_BRIDGE_SESSION_TOKEN).',
          );
          process.exit(2);
          return;
        }

        let relaySource: ExecBridgeRelaySource;
        if (hasAllDirect) {
          relaySource = {
            clientToken: clientToken!,
            relayUrl: relayUrl!,
            sessionToken: sessionToken!,
          };
        } else {
          if (!deviceId) {
            log.error(
              'Missing <deviceId>. Provide <deviceId> or pre-issued relay credentials (--relay-url, --client-token, --session-token).',
            );
            process.exit(2);
            return;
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
            return;
          }

          const workspaceId = resolveWorkspaceId(await resolveWorkspaceRef(options.workspace));
          relaySource = {
            deviceId,
            gatewayUrl: gw.endpoint.url,
            // Each bridged session opens with a fresh token: a workspace exec
            // token is bound to this device and lasts only minutes.
            token: (signal) =>
              resolveExecToken(
                auth,
                { deviceId, engine: gw.endpoint.engine, workspaceId },
                { signal },
              ),
            workspaceId,
          };
        }

        await runWithSignalAbort(async (signal) => {
          if (options.stdio) {
            // Keep stdout strictly for binary RBEP frames; route all logs to stderr.
            try {
              await runExecStdioBridge({
                ...relaySource,
                logger: {
                  error: (msg) => log.error(msg),
                  info: (msg) => console.error(msg),
                },
                signal,
              });
            } catch (err) {
              log.error((err as Error).message);
              process.exit(1);
            }
            return;
          }

          const bridge = listenAddr
            ? await createExecTcpBridge({
                ...relaySource,
                host: listenAddr.host,
                logger: {
                  error: (msg) => log.error(msg),
                  info: (msg) => log.info(msg),
                },
                port: listenAddr.port,
              })
            : await createExecSocketBridge({
                ...relaySource,
                logger: {
                  error: (msg) => log.error(msg),
                  info: (msg) => log.info(msg),
                },
                socketPath: options.socket!,
              });

          try {
            if (!signal.aborted) {
              await new Promise<void>((resolve) => {
                signal.addEventListener('abort', () => resolve(), { once: true });
              });
            }
          } finally {
            await bridge.close();
          }
        });
      },
    );

  // ── context ───────────────────────────────────────────

  device
    .command('context <deviceId> [path]')
    .description(
      'Prefetch remote agent files (AGENTS.md, AGENTS.override.md, CLAUDE.md, SKILL.md) via RBEP openFs without spawning a shell',
    )
    .option('--gateway <url>', 'Override device gateway URL')
    .option('--workspace <idOrSlug>', 'Target workspace pool')
    .option('--json', 'Output structured JSON instead of <device_agent_files>')
    .action(
      async (
        deviceId: string,
        targetPath: string | undefined,
        options: { gateway?: string; json?: boolean; workspace?: string },
      ) => {
        const auth = await resolveToken({});
        if (!auth) {
          log.error('Not logged in. Run `lh login` first.');
          process.exit(1);
          return;
        }
        const workspaceId = resolveWorkspaceId(await resolveWorkspaceRef(options.workspace));
        const target = await resolveCachedDeviceTarget({
          auth,
          deviceId,
          gatewayOverride: options.gateway,
          workspaceId,
        });
        if (!target.ok) {
          log.error(target.detail);
          if (target.fix) log.error(target.fix);
          process.exit(1);
          return;
        }
        const result = await pooledRemoteDeviceContext({
          deviceId,
          gatewayUrl: target.gatewayUrl,
          path: targetPath,
          token: target.token,
          workspaceId: target.workspaceId,
        });
        await warmDeviceTargetCache(target.cacheEntries);
        if (options.json) {
          outputJson(result);
          return;
        }
        const rendered = renderAgentFiles(result, {
          deviceId,
          sessionKey: resolveAgentFilesSessionKey(),
        });
        if (rendered) process.stdout.write(rendered);
      },
    );

  // ── _pool (hidden: local persistent RBEP connection pool host) ──

  device
    .command('_pool', { hidden: true })
    .description('Internal: run the local RBEP connection pool host for `lh device`')
    .action(async () => {
      const host = new RbepPoolHost({
        home: getPoolHomeDir(),
        onIdle: () => process.exit(0),
        version: cliVersion,
      });
      const started = await host.start();
      if (!started) {
        process.exit(0);
        return;
      }

      const shutdown = () => {
        void host.stop().finally(() => process.exit(0));
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });

  // ── pool status | stop ────────────────────────────────

  const poolCmd = device
    .command('pool')
    .description('Inspect or stop the local persistent RBEP connection pool');

  poolCmd
    .command('status')
    .description('Show warm pooled RBEP sessions on this machine')
    .option('--json', 'Output JSON')
    .action(async (options: { json?: boolean }) => {
      const status = await getPoolStatus();
      if (options.json) {
        outputJson(status ?? { running: false, sessions: [] });
        return;
      }
      if (!status) {
        console.log(pc.dim('RBEP connection pool is not running.'));
        return;
      }
      console.log(
        pc.bold(`RBEP Pool (pid ${status.pid}, ${status.sessions.length} warm session(s))`),
      );
      for (const s of status.sessions) {
        const ws = s.workspaceId ? ` [ws:${s.workspaceId}]` : '';
        console.log(
          `  ${s.deviceId}${ws}  active=${s.activeOps}  idle=${Math.round(s.idleMs / 1000)}s`,
        );
      }
    });

  poolCmd
    .command('stop')
    .description('Stop the local RBEP connection pool and close warm sessions')
    .action(async () => {
      const stopped = await stopPoolHost();
      if (stopped) log.info('Stopped local RBEP connection pool.');
      else console.log(pc.dim('RBEP connection pool is not running.'));
    });
}
