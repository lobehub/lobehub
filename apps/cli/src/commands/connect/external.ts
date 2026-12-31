/**
 * `lh connect external` — connect an agent that has its own runtime (any command line that
 * answers a prompt) to LobeHub as an External Agent, in one step:
 *
 * 1. **Record it on this machine.** Name, avatar, description and how to call it go to
 *    `~/.lobehub/external-agents/<id>.json`. The command only ever lives in that file; the server
 *    names the agent by id, so nobody who can edit the agent can make this machine run anything
 *    new.
 * 2. **Give it an identity of its own.** An agent row in LobeHub, bound to this machine, that
 *    can be added to Channels and mentioned like any other participant. Each run of it gets its
 *    own credential from the server, so what its `lh` calls do (post its reply, read its
 *    Channel) acts as that run alone — never with this machine owner's login.
 * 3. **Keep it connected.** A background connection that serves external agents only: every
 *    other remote operation on this machine (tools, files, git, agent runs) is refused.
 *
 * `list` shows what is recorded here; `remove` takes one away, after which no run reaches it.
 */
import type { ExternalAgentRegistration } from '@lobechat/heterogeneous-agents';
import { CUSTOM_EXTERNAL_AGENT_TYPE } from '@lobechat/heterogeneous-agents';
import {
  buildConnectAgentConfig,
  connectedAgentDefaultName,
  registeredExternalAgentDescriptor,
} from '@lobechat/heterogeneous-agents/connectAgent';
import {
  isValidExternalAgentId,
  listExternalAgentRegistrations,
  readExternalAgentRegistration,
  removeExternalAgentRegistration,
  resolveExternalAgentRegistryDir,
  toExternalAgentId,
  writeExternalAgentRegistration,
} from '@lobechat/heterogeneous-agents/externalAgentRegistry';
import type { Command } from 'commander';
import { Option } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../../api/client';
import { resolveWorkspaceId } from '../../api/workspace';
import { resolveToken } from '../../auth/resolveToken';
import { resolveCliDirName } from '../../constants/identity';
import { getRunningDaemonPid, readStatus, spawnDaemon } from '../../daemon/manager';
import { registerDevice, resolveDeviceIdentity } from '../../device/register';
import { readConnectServices } from '../../service/status';
import { outputJson, printTable } from '../../utils/format';
import { log } from '../../utils/logger';
import {
  deviceLabel,
  type DeviceRow,
  fail,
  findConnectedAgents,
  splitCommandLine,
} from '../agent/connect';
import { runCreator } from '../agent/runCreator';
import { resolveAppUrlBuilder } from '../task/url';
import { buildDaemonArgs } from './daemonArgs';

const REPLY_MODES = ['stdout', 'notify'] as const;

interface ExternalConnectOptions {
  avatar?: string;
  /** Commander's `--no-create` / `--no-start` negations. */
  create?: boolean;
  description?: string;
  exec?: string;
  id?: string;
  json?: string | boolean;
  name?: string;
  reply?: (typeof REPLY_MODES)[number];
  start?: boolean;
}

const registryDir = () => resolveExternalAgentRegistryDir(resolveCliDirName());

/** Validate the options and write the registry entry; rerunning with the same id updates it. */
export const registerExternalAgent = (options: ExternalConnectOptions) => {
  const title = options.name?.trim();
  if (!title) {
    fail('Name the agent: lh connect external --name <name> --exec "<command> {prompt}"');
  }
  if (!options.exec?.trim()) {
    fail(
      'Say how to run one turn of it: --exec "<command> {prompt}"',
      'Without {prompt} in the command, the prompt is written to its stdin.',
    );
  }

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

  const registration: ExternalAgentRegistration = {
    args,
    avatar: options.avatar?.trim() || undefined,
    command: command!,
    description: options.description?.trim() || undefined,
    reply: options.reply ?? 'stdout',
    title: title!,
  };
  const file = writeExternalAgentRegistration(id, registration, registryDir());
  return { file, id, registration };
};

/**
 * This machine's device row, registering it when `lh login` could not (no readable machine id
 * then; `lh connect` would register it the same way).
 */
const ensureThisDevice = async (
  client: Awaited<ReturnType<typeof getTrpcClient>>,
  userId: string | undefined,
): Promise<DeviceRow> => {
  const identity = resolveDeviceIdentity(userId);
  if (!identity) fail('Could not work out this machine’s device id.', 'Run lh login again.');

  const find = async () =>
    ((await client.device.listDevices.query()) as DeviceRow[]).find(
      (d) => d.deviceId === identity!.deviceId,
    );
  const existing = await find();
  if (existing) return existing;

  await registerDevice(await resolveToken({}), identity!);
  const registered = await find();
  if (!registered) fail('This machine could not be registered as a device.');
  return registered!;
};

type ConnectionState = 'external' | 'full' | 'none' | 'other-device' | 'service';

/**
 * Whether something on this machine already serves the device the agent is bound to. A
 * daemon or service enrolled as a workspace device runs under another identity, so it does not.
 */
const readConnectionState = async (deviceId: string): Promise<ConnectionState> => {
  const { services } = await readConnectServices();
  const service = services.find((s) => s.active || s.mainPid);
  if (!service && getRunningDaemonPid() === null) return 'none';

  const status = readStatus();
  // Before it first connects a running connection has not reported its device yet.
  if (status?.deviceId && status.deviceId !== deviceId) return 'other-device';
  if (service) return 'service';
  return status?.mode === 'external' ? 'external' : 'full';
};

/** Start the external-agents-only background connection, unless one already serves the device. */
const ensureConnection = async (deviceId: string): Promise<ConnectionState> => {
  const state = await readConnectionState(deviceId);
  if (state !== 'none') return state;

  // Personal, and serving external agents only.
  await spawnDaemon(buildDaemonArgs({ externalOnly: true }));
  return 'none';
};

const addExternalAgent = async (options: ExternalConnectOptions) => {
  const json = options.json !== undefined;
  const { file, id, registration } = registerExternalAgent(options);
  if (!json) log.info(`Recorded ${registration.title} on this machine: ${file}`);

  if (options.create === false) {
    if (json) outputJson({ externalAgentId: id }, undefined);
    else {
      console.log(
        `${pc.green('✓')} ${registration.title} is recorded here as ${pc.bold(id)}. Pick it as an agent’s driver under External agent.`,
      );
    }
    return;
  }

  // External agents are personal: they run on the owner's own machine, for the owner.
  if (resolveWorkspaceId()) {
    fail(
      'lh connect external connects a personal agent; leave the workspace scope first.',
      'Unset LOBEHUB_WORKSPACE_ID / --workspace and rerun.',
    );
  }

  const client = await getTrpcClient();
  const user = (await client.user.getUserState.query()) as {
    fullName?: string;
    userId?: string;
    username?: string;
  };
  const device = await ensureThisDevice(client, user?.userId);

  // One agent per registration on this device: a rerun refreshes it instead of adding another.
  const connected = await findConnectedAgents(client, device.deviceId, user?.userId);
  let agentId = connected.get(`${CUSTOM_EXTERNAL_AGENT_TYPE}:${id}`);
  const created = !agentId;
  if (!agentId) {
    const config = buildConnectAgentConfig({
      profile: {
        avatar: registration.avatar,
        description: registration.description,
        title: registration.title,
      },
      provider: registeredExternalAgentDescriptor({
        avatar: registration.avatar,
        id,
        title: registration.title,
      }),
      target: { deviceId: device.deviceId, kind: 'device' },
    });
    const name = connectedAgentDefaultName({ productTitle: config.title }) || registration.title;
    const result = (await client.agent.createAgent.mutate({
      ...runCreator(),
      config: { ...config, name },
    } as any)) as { agentId?: string; id?: string };
    agentId = (result.agentId || result.id)!;
  }

  const connection = options.start === false ? undefined : await ensureConnection(device.deviceId);
  const url = (await resolveAppUrlBuilder(client))(`/agent/${encodeURIComponent(agentId!)}`);

  if (json) {
    outputJson(
      { agentId, created, deviceId: device.deviceId, externalAgentId: id, url },
      typeof options.json === 'string' ? options.json : undefined,
    );
    return;
  }

  console.log(
    `${pc.green('✓')} ${registration.title} is connected to LobeHub as its own agent${created ? '' : ' (updated)'}.`,
  );
  printTable(
    [[registration.title, id, deviceLabel(device), agentId!, url]],
    ['NAME', 'ID', 'DEVICE', 'AGENT', 'URL'],
  );
  if (connection === 'none') {
    log.info('Started a background connection that serves external agents only.');
  } else if (connection === 'full') {
    log.info('The running lh connect daemon serves it.');
  } else if (connection === 'service') {
    log.info('The installed connect service serves it.');
  } else if (connection === 'other-device') {
    // Only one connection runs per machine, and the running one is another device (a
    // workspace enrollment): this agent's device stays offline until it is connected.
    log.warn(
      `The running lh connect serves another device, so ${registration.title} stays offline. Stop it (lh connect stop) and rerun, or run lh connect for your personal device.`,
    );
  }
};

const listExternalAgents = (options: { json?: string | boolean }) => {
  const agents = listExternalAgentRegistrations(registryDir()).map(({ id, registration }) => ({
    command: [registration.command, ...registration.args].join(' '),
    id,
    reply: registration.reply,
    title: registration.title,
  }));

  if (options.json !== undefined) {
    outputJson(agents, typeof options.json === 'string' ? options.json : undefined);
    return;
  }
  if (agents.length === 0) {
    console.log('No external agent is recorded on this machine.');
    console.log(
      pc.dim('Connect one with: lh connect external --name <name> --exec "<command> {prompt}"'),
    );
    return;
  }
  printTable(
    agents.map((a) => [a.title, a.id, a.reply, a.command]),
    ['NAME', 'ID', 'REPLY', 'COMMAND'],
  );
};

const removeExternalAgent = (id: string) => {
  if (!readExternalAgentRegistration(id, registryDir())) {
    fail(`No external agent "${id}" is recorded on this machine.`, 'See lh connect external list.');
  }

  removeExternalAgentRegistration(id, registryDir());
  console.log(
    `${pc.green('✓')} Removed ${id} from this machine; its runs are refused here from now on. Its agent in LobeHub stays until you delete it there.`,
  );
};

export function registerConnectExternalCommand(connectCmd: Command) {
  const external = connectCmd
    .command('external')
    .description(
      'Connect any agent with its own runtime to LobeHub as an External Agent with its own identity',
    )
    .option('-n, --name <name>', 'Its name in LobeHub')
    .option(
      '--exec <command>',
      'How to run one turn: {prompt} and {sessionId} are filled in; without {prompt} the prompt goes to stdin',
    )
    .addOption(
      new Option(
        '--reply <mode>',
        'How it answers: `stdout` (its output is the reply) or `notify` (it calls lh notify itself)',
      )
        .choices(REPLY_MODES)
        .default('stdout'),
    )
    .option('--id <id>', 'Id on this machine (defaults to one derived from --name)')
    .option('--avatar <url>', 'Avatar URL or emoji')
    // No `-d`: `lh connect` claims it for --daemon.
    .option('--description <desc>', 'What it does')
    .option('--no-create', 'Only record it on this machine; pick it as a driver in LobeHub later')
    .option('--no-start', 'Do not start the background connection')
    .option('--json [fields]', 'Output JSON, optionally selecting fields')
    .addHelpText(
      'after',
      `
Examples:
  lh connect external --name Dot --exec "dot run --query {prompt}"
  lh connect external --name Dot --exec "dot run" --reply notify
  lh connect external list
  lh connect external remove dot`,
    )
    .action(addExternalAgent);

  external
    .command('list')
    .description('List the external agents recorded on this machine')
    .option('--json [fields]', 'Output JSON, optionally selecting fields')
    // `external` takes --json too, and claims it wherever it appears on the line.
    .action((_options: unknown, command: Command) =>
      listExternalAgents(command.optsWithGlobals<{ json?: string | boolean }>()),
    );

  external
    .command('remove <id>')
    .description('Remove an external agent from this machine')
    .action(removeExternalAgent);
}
