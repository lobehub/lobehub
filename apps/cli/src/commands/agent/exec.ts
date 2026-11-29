import type { Command } from 'commander';

import { getTrpcClient } from '../../api/client';
import { resolveWorkspaceRef } from '../../api/workspaceRef';
import { resolveToken } from '../../auth/resolveToken';
import { runRemoteDeviceExec } from '../../device/execRelay';
import {
  describeDeviceGatewayFailure,
  resolveCliDeviceGateway,
} from '../../device/gatewayEndpoint';
import { log } from '../../utils/logger';
import { resolveAgentId } from './resolveAgentId';

const PROVIDER_DEFAULT_CLI: Record<string, string> = {
  'claude-code': 'claude',
  'codex': 'codex',
  'opencode': 'opencode',
};

interface AgentExecOptions {
  cwd?: string;
  env: string[];
  gateway?: string;
  tty?: boolean;
  workspace?: string;
}

function resolveBoundDeviceId(config: any): string | undefined {
  const candidate =
    config?.agencyConfig?.boundDeviceId || config?.agencyConfig?.deviceId || config?.deviceId;
  return typeof candidate === 'string' && candidate.trim().length > 0
    ? candidate.trim()
    : undefined;
}

function resolveDefaultArgv(config: any, command: string[]): string[] {
  if (command.length > 0) return command;

  const provider = config?.agencyConfig?.heterogeneousProvider;
  if (typeof provider?.command === 'string' && provider.command.trim().length > 0) {
    return [provider.command.trim()];
  }

  const providerType =
    typeof provider?.type === 'string'
      ? provider.type
      : typeof config?.provider === 'string'
        ? config.provider
        : undefined;

  if (providerType && PROVIDER_DEFAULT_CLI[providerType]) {
    return [PROVIDER_DEFAULT_CLI[providerType]];
  }

  return ['/bin/sh'];
}

function resolveDefaultCwd(config: any, deviceId: string, override?: string): string | undefined {
  if (override) return override;

  const byDevice = config?.agencyConfig?.workingDirByDevice?.[deviceId];
  const fromDeviceMap =
    typeof byDevice === 'string' ? byDevice : byDevice?.git?.activeWorktree || byDevice?.path;
  if (typeof fromDeviceMap === 'string' && fromDeviceMap.length > 0) {
    return fromDeviceMap;
  }

  const legacy =
    config?.chatConfig?.workingDirectory ||
    config?.chatConfig?.runtimeEnv?.workingDirectory ||
    config?.workingDirectory;
  return typeof legacy === 'string' && legacy.length > 0 ? legacy : undefined;
}

async function resolveAgentConfig(
  client: Awaited<ReturnType<typeof getTrpcClient>>,
  agentRef: string,
): Promise<any | null> {
  try {
    const byId = await client.agent.getAgentConfigById.query({ agentId: agentRef });
    if (byId) return byId;
  } catch {
    // Fall through to slug lookup.
  }

  let resolvedId: string | undefined;
  try {
    resolvedId = await resolveAgentId(client, { slug: agentRef });
  } catch {
    return null;
  }
  if (!resolvedId) return null;

  return await client.agent.getAgentConfigById.query({ agentId: resolvedId });
}

export function registerAgentExecCommand(agent: Command) {
  agent
    .command('exec <agent> [command...]')
    .description("Run a command on an agent's bound device")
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
    .option('--workspace <id|slug>', 'Reach the agent and device through this workspace context')
    .action(async (agentRef: string, command: string[], options: AgentExecOptions) => {
      const envMap: Record<string, string> = {};
      for (const entry of options.env) {
        const eq = entry.indexOf('=');
        if (eq <= 0) {
          log.error(`Invalid --env value "${entry}" (expected KEY=VALUE).`);
          process.exit(2);
          return;
        }
        envMap[entry.slice(0, eq)] = entry.slice(eq + 1);
      }

      const workspaceId = await resolveWorkspaceRef(options.workspace);
      const client = await getTrpcClient(workspaceId);
      const config = await resolveAgentConfig(client, agentRef);
      if (!config) {
        log.error(`Agent not found: ${agentRef}`);
        process.exit(1);
        return;
      }

      const deviceId = resolveBoundDeviceId(config);
      if (!deviceId) {
        log.error(
          `Agent "${agentRef}" has no bound device. Bind it with 'lh agent connect' or run 'lh device exec <deviceId>' directly.`,
        );
        process.exit(1);
        return;
      }

      const argv = resolveDefaultArgv(config, command);
      const cwd = resolveDefaultCwd(config, deviceId, options.cwd);

      const auth = await resolveToken({});
      const gw = await resolveCliDeviceGateway({
        override: options.gateway,
        serverUrl: auth.serverUrl,
      });
      if (!gw.ok) {
        const { detail, fix } = describeDeviceGatewayFailure(gw, auth.serverUrl);
        log.error(`${detail}\n${fix}`);
        process.exit(1);
        return;
      }

      const execWorkspaceId =
        workspaceId ??
        (typeof config?.workspaceId === 'string' && config.workspaceId.length > 0
          ? config.workspaceId
          : undefined);

      try {
        const code = await runRemoteDeviceExec({
          argv,
          cwd,
          deviceId,
          env: envMap,
          gatewayUrl: gw.endpoint.url,
          token: auth.token,
          tty: options.tty,
          workspaceId: execWorkspaceId,
        });
        process.exit(code);
      } catch (err) {
        log.error((err as Error).message);
        process.exit(1);
      }
    });
}
