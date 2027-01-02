import type { Command } from 'commander';

import { getTrpcClient } from '../../api/client';
import { resolveWorkspaceId } from '../../api/workspace';
import { resolveWorkspaceRef } from '../../api/workspaceRef';
import { log } from '../../utils/logger';
import {
  addRemoteExecOptions,
  executeRemoteDeviceCommand,
  parseEnvEntries,
  parseTimeoutOption,
  type RemoteExecCliOptions,
} from '../remoteExec';
import { resolveAgentId } from './resolveAgentId';

const PROVIDER_DEFAULT_CLI: Record<string, string> = {
  'claude-code': 'claude',
  'codex': 'codex',
  'opencode': 'opencode',
};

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

  return [];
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
  addRemoteExecOptions(
    agent
      .command('exec <agent> [command...]')
      .description("Run a command on an agent's bound device"),
    'Reach the agent and device through this workspace context',
  ).action(async (agentRef: string, command: string[], options: RemoteExecCliOptions) => {
    const env = parseEnvEntries(options.env);
    if (!env) return;
    const timeoutMs = parseTimeoutOption(options.timeout);
    if (timeoutMs === null) return;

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
    const execWorkspaceId =
      resolveWorkspaceId(workspaceId) ??
      (typeof config?.workspaceId === 'string' && config.workspaceId.length > 0
        ? config.workspaceId
        : undefined);

    await executeRemoteDeviceCommand({
      argv,
      cwd,
      deviceId,
      env,
      gateway: options.gateway,
      timeoutMs,
      tty: options.tty,
      workspaceId: execWorkspaceId,
    });
  });
}
