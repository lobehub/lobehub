/**
 * `lh agent connect [types...]` — the CLI counterpart of the Web "Connect
 * agent" wizard: scan a connected device for agent CLIs (Claude Code, Codex,
 * Antigravity, …) and external agents (OpenClaw, Hermes, the ones registered on
 * it) and create one agent per pick, bound to that device.
 *
 * `--exec` connects any other agent as an external agent: its command is written
 * to this machine's registry (`~/.lobehub/external-agents/<id>.json`) and the
 * agent row only names it, so the server never holds a command for the device.
 *
 * The device is this machine by default, in the pool of the current scope: a
 * workspace device inside a workspace, else the personal one. Both the scan
 * (`device.scanAgents`) and the agent config (`buildConnectAgentConfig`) are
 * the ones the wizard uses, so a CLI-created agent matches a wizard-created one.
 */
import type {
  ExternalAgentListing,
  HeterogeneousAgentScanMap,
} from '@lobechat/heterogeneous-agents';
import { CUSTOM_EXTERNAL_AGENT_TYPE, isExternalAgentType } from '@lobechat/heterogeneous-agents';
import type { ConnectableAgentDescriptor } from '@lobechat/heterogeneous-agents/connectAgent';
import {
  buildConnectAgentConfig,
  CONNECTABLE_AGENT_DESCRIPTORS,
  connectedAgentDefaultName,
  getConnectableAgentDescriptor,
  registeredExternalAgentDescriptor,
} from '@lobechat/heterogeneous-agents/connectAgent';
import {
  isValidExternalAgentId,
  resolveExternalAgentRegistryDir,
  toExternalAgentId,
  writeExternalAgentRegistration,
} from '@lobechat/heterogeneous-agents/externalAgentRegistry';
import type { Command } from 'commander';
import { Option } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../../api/client';
import { resolveWorkspaceId } from '../../api/workspace';
import { resolveCliDirName } from '../../constants/identity';
import { resolveDeviceIdentity, resolveWorkspaceDeviceIdentity } from '../../device/register';
import { loadOrCreateConnectionId } from '../../settings';
import { confirm, outputJson, printTable } from '../../utils/format';
import { log } from '../../utils/logger';
import { resolveAppUrlBuilder } from '../task/url';

const VISIBILITIES = ['private', 'public'] as const;
type Visibility = (typeof VISIBILITIES)[number];

const REPLY_MODES = ['stdout', 'notify'] as const;
type ReplyMode = (typeof REPLY_MODES)[number];

interface ConnectOptions {
  avatar?: string;
  description?: string;
  device?: string;
  exec?: string;
  id?: string;
  json?: string | boolean;
  name?: string;
  registerOnly?: boolean;
  reply?: ReplyMode;
  visibility?: Visibility;
  yes?: boolean;
}

/**
 * Split `--exec` into argv the way a POSIX shell would for plain words, quotes and backslash
 * escapes — without running a shell, so nothing in it is ever evaluated.
 */
export const splitCommandLine = (line: string): string[] => {
  const words: string[] = [];
  let current = '';
  let inWord = false;
  let quote: '"' | "'" | undefined;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (quote) {
      if (char === quote) quote = undefined;
      else if (char === '\\' && quote === '"' && i + 1 < line.length) current += line[++i];
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
    } else if (char === '\\' && i + 1 < line.length) {
      current += line[++i];
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) words.push(current);
      current = '';
      inWord = false;
    } else {
      current += char;
      inWord = true;
    }
  }
  if (quote) throw new Error(`Unterminated ${quote} quote in --exec`);
  if (inWord) words.push(current);
  return words;
};

/** Where a connected agent of this descriptor is keyed: registered agents by their id. */
export const connectionKey = (type: string, externalAgentId?: string) =>
  type === CUSTOM_EXTERNAL_AGENT_TYPE && externalAgentId ? `${type}:${externalAgentId}` : type;

export interface DeviceRow {
  deviceId: string;
  friendlyName?: string | null;
  hostname?: string | null;
  online?: boolean;
  scope?: 'personal' | 'workspace';
}

export const fail = (message: string, hint?: string): never => {
  log.error(message);
  if (hint) console.log(pc.dim(hint));
  process.exit(1);
  // `process.exit` is mocked in tests; stop the action there too.
  throw new Error(message);
};

/** Same label as the Web wizard. */
export const deviceLabel = (device: DeviceRow) =>
  device.friendlyName || device.hostname || device.deviceId;

const connectHint = (workspaceId?: string) =>
  workspaceId
    ? `Connect this machine to the workspace first: lh connect --workspace ${workspaceId}`
    : 'Connect this machine first: lh connect';

/**
 * The device to bind: `--device`, else this machine's identity in the current
 * scope's pool. Inside a workspace only workspace devices qualify, as in the
 * wizard's picker — a personal device is not reachable by the workspace.
 */
const resolveTargetDevice = async (
  devices: DeviceRow[],
  options: { deviceId?: string; userId?: string; workspaceId?: string },
): Promise<DeviceRow> => {
  const { deviceId, userId, workspaceId } = options;
  const eligible = workspaceId ? devices.filter((d) => d.scope === 'workspace') : devices;

  if (deviceId) {
    const device = eligible.find((d) => d.deviceId === deviceId);
    if (!device) {
      fail(
        workspaceId
          ? `Device ${deviceId} is not a device of workspace ${workspaceId}.`
          : `Device ${deviceId} not found.`,
        'List the devices you can bind with: lh device list',
      );
    }
    return device!;
  }

  const ownId = workspaceId
    ? resolveWorkspaceDeviceIdentity(workspaceId, undefined, loadOrCreateConnectionId()).deviceId
    : resolveDeviceIdentity(userId)?.deviceId;
  const device = ownId ? eligible.find((d) => d.deviceId === ownId) : undefined;
  if (!device) {
    fail(
      workspaceId
        ? `This machine is not connected to workspace ${workspaceId}.`
        : 'This machine is not connected to LobeHub.',
      `${connectHint(workspaceId)}\nOr bind another device with --device <deviceId> (see lh device list).`,
    );
  }
  return device!;
};

/** Resolve the named types before any network call, so a typo fails first. */
const resolveNamedProviders = (types: string[]): ConnectableAgentDescriptor[] =>
  [...new Set(types)].map((type) => {
    const descriptor = getConnectableAgentDescriptor(type);
    if (!descriptor) {
      fail(
        `Unknown agent type: ${type}`,
        `Known types: ${CONNECTABLE_AGENT_DESCRIPTORS.map((d) => d.type).join(', ')}`,
      );
    }
    return descriptor!;
  });

/** The descriptors to connect: the named ones, else everything the scan found. */
const selectAvailable = (
  named: ConnectableAgentDescriptor[],
  agents: HeterogeneousAgentScanMap,
  externalAgents: ExternalAgentListing[] = [],
): ConnectableAgentDescriptor[] => {
  if (named.length === 0) {
    return [
      ...CONNECTABLE_AGENT_DESCRIPTORS.filter((d) => agents[d.type]?.available),
      ...externalAgents.filter((a) => a.available).map(registeredExternalAgentDescriptor),
    ];
  }

  for (const descriptor of named) {
    const status = agents[descriptor.type];
    if (!status?.available) {
      fail(
        `${descriptor.title} was not found on the device${status?.reason ? `: ${status.reason}` : '.'}`,
        'Install it on that device (or put it on its PATH), then rerun.',
      );
    }
  }
  return named;
};

/**
 * Agent types the caller already has an agent for on the device, so a rerun
 * connects only what is missing. Teammates' agents on a shared workspace device
 * do not count: each member connects their own. Best effort: when the lookup fails the
 * command still connects, it just cannot skip duplicates.
 */
export const findConnectedAgents = async (
  client: Awaited<ReturnType<typeof getTrpcClient>>,
  deviceId: string,
  userId: string | undefined,
): Promise<Map<string, string>> => {
  const connected = new Map<string, string>();
  try {
    const { agents } = (await client.device.getDeviceActivity.query({ deviceId })) as {
      agents: Array<{ id: string }>;
    };
    const configs = await Promise.all(
      agents.map((agent) => client.agent.getAgentConfigById.query({ agentId: agent.id })),
    );
    configs.forEach((config: any, index: number) => {
      const provider = config?.agencyConfig?.heterogeneousProvider;
      if (!provider?.type || config.userId !== userId) return;
      const key = connectionKey(provider.type, provider.externalAgentId);
      if (connected.has(key)) return;
      connected.set(key, agents[index].id);
    });
  } catch (error) {
    log.warn(
      `Could not list the agents already on this device, so duplicates are not skipped: ${(error as Error).message}`,
    );
  }
  return connected;
};

/**
 * `--exec`: write the agent to this machine's registry and describe it as a connectable row.
 * Rerunning with the same name updates the registration in place.
 */
const registerExecAgent = (types: string[], options: ConnectOptions) => {
  if (options.json === undefined) {
    log.warn(
      '`lh agent connect --exec` is replaced by `lh connect external --name <name> --exec "<command>"`, which also gives the agent its own identity and a connection that serves it alone.',
    );
  }
  if (types.length > 0) fail('--exec connects one agent of its own; drop the agent types.');
  if (options.device) {
    fail(
      '--exec registers the agent on this machine, so it binds to this machine.',
      'Run the command on the device that should run the agent.',
    );
  }
  const title = options.name?.trim();
  if (!title) fail('--exec needs a name: lh agent connect --exec "<command>" -n <name>');

  const id = options.id?.trim() || toExternalAgentId(title!);
  if (!isValidExternalAgentId(id)) {
    fail(
      `Cannot use "${id}" as an id.`,
      'Pass --id with lowercase letters, digits and dashes, e.g. --id dot',
    );
  }

  let argv: string[] = [];
  try {
    argv = splitCommandLine(options.exec!);
  } catch (error) {
    fail((error as Error).message);
  }
  const [command, ...args] = argv;
  if (!command) fail('--exec needs a command.');

  const description = options.description?.trim() || undefined;
  const avatar = options.avatar?.trim() || undefined;
  const file = writeExternalAgentRegistration(
    id,
    {
      args,
      avatar,
      command: command!,
      description,
      reply: options.reply ?? 'stdout',
      title: title!,
    },
    resolveExternalAgentRegistryDir(resolveCliDirName()),
  );
  if (options.json === undefined) log.info(`Registered ${title} on this machine: ${file}`);

  return {
    descriptor: registeredExternalAgentDescriptor({ avatar, id, title: title! }),
    id,
    profile: { avatar, description, title: title! },
  };
};

export function registerAgentConnectCommand(agent: Command) {
  agent
    .command('connect [types...]')
    .description(
      'Scan a connected device for agent CLIs and external agents and create agents bound to it, or connect any agent with --exec',
    )
    .option(
      '--exec <command>',
      'Connect any agent as an external agent: the command to run one turn ({prompt}, {sessionId} are filled in; without {prompt} the prompt goes to stdin). Needs --name',
    )
    .addOption(
      new Option(
        '--reply <mode>',
        'With --exec: how the agent answers — `stdout` (its output is the reply) or `notify` (it calls lh notify itself)',
      )
        .choices(REPLY_MODES)
        .default('stdout'),
    )
    .option('--id <id>', 'With --exec: registry id (defaults to one derived from --name)')
    .option('--avatar <url>', 'With --exec: avatar URL or emoji')
    .option(
      '--register-only',
      'With --exec: only register the agent on this machine, then pick it as a driver in LobeHub',
    )
    .option(
      '--device <deviceId>',
      'Bind to this device instead of this machine (see lh device list)',
    )
    .addOption(
      new Option(
        '--visibility <visibility>',
        'Who can see the agents in a workspace: `private` (only you) or `public` (workspace members)',
      )
        .choices(VISIBILITIES)
        .default('private'),
    )
    .option('-n, --name <name>', 'Agent name (only when connecting one agent)')
    .option('-d, --description <desc>', 'Agent description (only when connecting one agent)')
    .option('--yes', 'Skip confirmation prompt')
    .option('--json [fields]', 'Output the created agents as JSON, optionally selecting fields')
    .addHelpText(
      'after',
      `
Examples:
  lh agent connect                       Connect every agent CLI found on this machine
                                         (types already connected to it are skipped)
  lh agent connect antigravity --yes     Connect Antigravity without prompting
  lh agent connect codex --visibility public --device <deviceId>
  lh agent connect --exec "dot run --query {prompt}" -n Dot
                                         Connect any agent as an external agent; it keeps
                                         its own runtime, and its answer is its output
  lh agent connect --exec "dot run" -n Dot --register-only
                                         Only register it here (prompt goes to stdin), then
                                         pick it as a driver in LobeHub`,
    )
    .action(async (types: string[], options: ConnectOptions) => {
      if (options.registerOnly && !options.exec) fail('--register-only goes with --exec.');
      const registered = options.exec ? registerExecAgent(types, options) : undefined;
      if (registered && options.registerOnly) {
        if (options.json !== undefined) {
          outputJson({ registered: registered.id }, undefined);
        } else {
          console.log(
            `${pc.green('✓')} ${registered.profile.title} is registered on this machine as ${pc.bold(registered.id)}.`,
          );
          console.log(
            pc.dim(
              'Pick it in an agent’s Driver settings under External agent, or run this without --register-only to create an agent for it.',
            ),
          );
        }
        return;
      }
      if (!registered && (options.name || options.description) && types.length !== 1) {
        fail('--name and --description need exactly one agent type, e.g. lh agent connect codex');
      }
      const named = registered ? [registered.descriptor] : resolveNamedProviders(types);

      const client = await getTrpcClient();
      const workspaceId = resolveWorkspaceId();

      const [user, devices] = await Promise.all([
        client.user.getUserState.query() as Promise<any>,
        client.device.listDevices.query() as Promise<DeviceRow[]>,
      ]);

      const device = await resolveTargetDevice(devices, {
        // The registry entry lives on this machine, so an --exec agent binds here.
        deviceId: registered ? undefined : options.device,
        userId: user?.userId,
        workspaceId,
      });
      if (!device.online) {
        fail(
          `Device ${deviceLabel(device)} is offline.`,
          options.device ? 'Run lh connect on that device, then rerun.' : connectHint(workspaceId),
        );
      }

      const label = deviceLabel(device);
      // An --exec agent was just registered here; there is nothing to scan for.
      const scan = registered
        ? { agents: {} as HeterogeneousAgentScanMap, externalAgents: [] as ExternalAgentListing[] }
        : await client.device.scanAgents.query({ deviceId: device.deviceId });
      if ('error' in scan && scan.error) fail(`Could not scan ${label}: ${scan.error}`);

      const available = registered
        ? named
        : selectAvailable(named, scan.agents, scan.externalAgents);
      if (available.length === 0) {
        fail(
          `No external agent CLI found on ${label}.`,
          `Supported: ${CONNECTABLE_AGENT_DESCRIPTORS.map((d) => d.title).join(', ')}`,
        );
      }

      const connected = await findConnectedAgents(client, device.deviceId, user?.userId);
      const keyOf = (p: ConnectableAgentDescriptor) => connectionKey(p.type, p.externalAgentId);
      const skipped = available
        .filter((p) => connected.has(keyOf(p)))
        .map((p) => ({ id: connected.get(keyOf(p))!, title: p.title, type: p.type }));
      // `--json` keeps stdout parseable; skipped agents are in its payload instead.
      if (options.json === undefined) {
        for (const s of skipped) {
          log.info(`${s.title} is already connected to ${label} (${s.id}); skipping.`);
        }
      }
      const providers = available.filter((p) => !connected.has(keyOf(p)));

      // Visibility only exists inside a workspace; personal agents are the owner's.
      const visibility = workspaceId ? options.visibility : undefined;

      if (providers.length > 0 && !options.yes) {
        const names = providers.map((p) => p.title).join(', ');
        const where = workspaceId ? ` in workspace ${workspaceId} as ${visibility}` : '';
        const confirmed = await confirm(
          `Create ${providers.length} agent(s) bound to ${label}${where}: ${names}?`,
        );
        if (!confirmed) {
          console.log('Cancelled.');
          return;
        }
      }

      const buildUrl = await resolveAppUrlBuilder(client);
      const ownerName = user?.fullName || user?.username;
      const created: Array<{
        id: string;
        title: string;
        type: string;
        url: string;
        version?: string;
      }> = [];

      // Sequential: a failure stops before creating the rest; a rerun skips the
      // ones already created, since they are now bound to the device.
      for (const provider of providers) {
        const profile = registered
          ? registered.profile
          : provider.kind === 'external' && isExternalAgentType(provider.type)
            ? await client.device.getAgentProfile
                .query({
                  agentId: provider.externalAgentId,
                  deviceId: device.deviceId,
                  platform: provider.type,
                })
                .catch(() => undefined)
            : undefined;
        const config = buildConnectAgentConfig({
          overrides: { description: options.description, name: options.name },
          profile,
          provider,
          target: { deviceId: device.deviceId, kind: 'device' },
        });
        const title =
          config.name ||
          connectedAgentDefaultName({
            ownerName,
            productTitle: config.title,
            visibility,
            workspaceId,
          }) ||
          provider.title;

        try {
          const result = (await client.agent.createAgent.mutate({
            config: { ...config, name: title },
            ...(visibility ? { visibility } : {}),
          } as any)) as { agentId?: string; id?: string };
          const id = (result.agentId || result.id)!;
          created.push({
            id,
            title,
            type: provider.type,
            url: buildUrl(`/agent/${encodeURIComponent(id)}`),
            version: scan.agents[provider.type]?.version,
          });
        } catch (error) {
          if (created.length > 0) {
            log.warn(`Created before the failure: ${created.map((c) => c.id).join(', ')}`);
          }
          fail(`Failed to create the ${provider.title} agent: ${(error as Error).message}`);
        }
      }

      if (options.json !== undefined) {
        const fields = typeof options.json === 'string' ? options.json : undefined;
        outputJson({ created, deviceId: device.deviceId, skipped }, fields);
        return;
      }

      if (created.length === 0) {
        console.log(`${pc.green('✓')} Everything found on ${pc.bold(label)} is already connected.`);
        return;
      }
      console.log(`${pc.green('✓')} Connected ${created.length} agent(s) on ${pc.bold(label)}:`);
      printTable(
        created.map((c) => [c.title, c.type, c.version ?? '', c.id, c.url]),
        ['NAME', 'TYPE', 'VERSION', 'ID', 'URL'],
      );
      console.log(
        pc.dim(
          'An agent CLI that needs sign-in (e.g. Antigravity, Codex) must be signed in on the device before its first run.',
        ),
      );
    });
}
