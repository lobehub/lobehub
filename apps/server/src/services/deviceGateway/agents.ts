/**
 * Agent-facing device RPCs: CLI quotas and model catalogs, agent run dispatch,
 * and tool / MCP / message-API calls.
 */
import {
  describeGatewayRequestFailure,
  type DeviceMessageApiResult,
  type DeviceToolCallResult,
  type GatewayMcpParams,
  type GatewayToolCallCompletion,
} from '@lobechat/device-gateway-client';
import type {
  HeterogeneousAgentCliJob,
  HeterogeneousAgentCliJobAction,
  HeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import type {
  PrewarmHeteroAgentParams,
  PrewarmHeteroAgentResult,
} from '@lobechat/heterogeneous-agents/protocol';
import type {
  AntigravityQuotaParams,
  AntigravityQuotaSnapshot,
  ClaudeCodeAccountRouting,
  ClaudeCodeQuotaSnapshot,
  CodexQuotaSnapshot,
  KimiCodeQuotaSnapshot,
  SubscriptionAccountRouting,
} from '@lobechat/heterogeneous-agents/quota';
import type {
  AgentRunCredential,
  CodexCollaborationMode,
  DeviceClient,
  DeviceUnavailableErrorData,
  HeteroBrainExecTarget,
  HeteroBuiltinTools,
  HeteroCallerTool,
  HeterogeneousAgentModelCatalog,
  HeteroHandToolsMode,
  HeteroPermissionMode,
  ListHeterogeneousAgentModelsParams,
} from '@lobechat/types';
import type { ReadResourceResult } from '@modelcontextprotocol/client';
import debug from 'debug';

import type { McpTool } from '@/libs/mcp/types';

import { invokeDeviceRead } from './deviceRead';
import type { DeviceClientGetter } from './types';

const log = debug('lobe-server:device-gateway');

const isUnsupportedClaudeQuotaRpcError = (error: string | undefined): boolean => {
  if (!error) return false;
  return (
    error.includes('Unknown device RPC method') ||
    error.includes('external agents only') ||
    error.includes('lh connect external')
  );
};

/**
 * Claude Code subscription quota of the login on a remote device. The device
 * samples the Anthropic usage API with its local credentials — same sampler
 * as the desktop IPC path. Older or external-only device clients that reject
 * the RPC return an explicit `unsupported-client` unavailable snapshot so
 * callers can stop polling them.
 */
export async function claudeCodeQuota(
  getClient: DeviceClientGetter,
  params: {
    deviceId: string;
    env?: Record<string, string>;
    force?: boolean;
    userId: string;
    workspaceId?: string;
  },
): Promise<ClaudeCodeQuotaSnapshot | undefined> {
  const { deviceId, env, force, userId, workspaceId } = params;
  const client = getClient();
  if (!client) return undefined;

  try {
    const result = await client.invokeRpc<ClaudeCodeQuotaSnapshot>(
      { deviceId, timeout: 15_000, userId, workspaceId },
      { method: 'getClaudeCodeQuota', params: { env, force } },
    );

    if (!result.success || result.data === undefined) {
      if (isUnsupportedClaudeQuotaRpcError(result.error)) {
        log('getClaudeCodeQuota: unsupported client for deviceId=%s — %s', deviceId, result.error);
        return {
          error: null,
          provider: 'claude-code',
          reason: 'unsupported-client',
          scopedWeekly: null,
          session: null,
          status: 'unavailable',
          updatedAt: Date.now(),
          weekly: null,
        };
      }
      log('getClaudeCodeQuota: failed for deviceId=%s — %s', deviceId, result.error);
      return undefined;
    }

    return result.data;
  } catch (error) {
    log('getClaudeCodeQuota: error for deviceId=%s — %O', deviceId, error);
    return undefined;
  }
}

/**
 * Ask a device to start a Claude Code its next run of `params.agentId` can
 * claim. Best-effort: `undefined` when the device is offline, too old to know
 * the RPC, or failed — the next run then starts cold, as before.
 */
export function prewarmHeteroAgent(
  getClient: DeviceClientGetter,
  params: { deviceId: string; userId: string; workspaceId?: string },
  rpcParams: PrewarmHeteroAgentParams,
) {
  return invokeDeviceRead<PrewarmHeteroAgentResult>(
    getClient,
    'prewarmHeteroAgent',
    { ...params, timeout: 5000 },
    { ...rpcParams },
  );
}

/** Codex subscription quota sampled from the login on a remote device. */
export function codexQuota(
  getClient: DeviceClientGetter,
  params: {
    command?: string;
    deviceId: string;
    env?: Record<string, string>;
    force?: boolean;
    userId: string;
    workspaceId?: string;
  },
) {
  return invokeDeviceRead<CodexQuotaSnapshot>(getClient, 'getCodexQuota', params, {
    command: params.command,
    env: params.env,
    force: params.force,
  });
}

/** Native agy quota; relay only, without quota-history ingestion. */
export function antigravityQuota(
  getClient: DeviceClientGetter,
  params: AntigravityQuotaParams & {
    deviceId: string;
    userId: string;
    workspaceId?: string;
  },
) {
  return invokeDeviceRead<AntigravityQuotaSnapshot>(
    getClient,
    'getAntigravityQuota',
    { ...params, timeout: 30_000 },
    {
      command: params.command,
      env: params.env,
      force: params.force,
    },
  );
}

/** Kimi Code subscription quota sampled from the login on a remote device. */
export function kimiCodeQuota(
  getClient: DeviceClientGetter,
  params: {
    deviceId: string;
    env?: Record<string, string>;
    force?: boolean;
    userId: string;
    workspaceId?: string;
  },
) {
  return invokeDeviceRead<KimiCodeQuotaSnapshot>(getClient, 'getKimiCodeQuota', params, {
    env: params.env,
    force: params.force,
  });
}

/** A remote agent CLI install or update as the server relays it. */
export type AgentCliJobResult =
  | { job: HeterogeneousAgentCliJob | null; status: 'ok' }
  | { message: string; status: 'unavailable' | 'unsupported' };

interface AgentCliJobTarget {
  deviceId: string;
  type: string;
  userId: string;
  workspaceId?: string;
}

const invokeAgentCliJob = async (
  getClient: DeviceClientGetter,
  method: 'getHeterogeneousAgentCliJob' | 'startHeterogeneousAgentCliJob',
  { deviceId, userId, workspaceId }: AgentCliJobTarget,
  params: { action?: HeterogeneousAgentCliJobAction; type: string },
): Promise<AgentCliJobResult> => {
  const client = getClient();
  if (!client) return { message: 'Device Gateway is not configured', status: 'unavailable' };

  try {
    const result = await client.invokeRpc<HeterogeneousAgentCliJob | null>(
      { deviceId, timeout: 15_000, userId, workspaceId },
      { method, params },
    );
    if (result.success) return { job: result.data ?? null, status: 'ok' };

    const message = result.error || `${method} failed`;
    log('%s: failed for deviceId=%s — %s', method, deviceId, message);
    return {
      message,
      status: message.includes('Unknown device RPC method') ? 'unsupported' : 'unavailable',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('%s: error for deviceId=%s — %s', method, deviceId, message);
    return { message, status: 'unavailable' };
  }
};

/**
 * Start installing or updating an agent CLI on a device. The device runs it in
 * the background, so this returns at once and the caller polls `getAgentCliJob`
 * until the job ends.
 */
export const startAgentCliJob = async (
  getClient: DeviceClientGetter,
  { action, ...target }: AgentCliJobTarget & { action: HeterogeneousAgentCliJobAction },
) => {
  const result = await invokeAgentCliJob(getClient, 'startHeterogeneousAgentCliJob', target, {
    action,
    type: target.type,
  });
  if (result.status !== 'ok') return result;
  return result.job
    ? { job: result.job, status: result.status }
    : { message: 'The device started no job', status: 'unavailable' as const };
};

/** The latest install or update of an agent CLI on a device. */
export const getAgentCliJob = (getClient: DeviceClientGetter, target: AgentCliJobTarget) =>
  invokeAgentCliJob(getClient, 'getHeterogeneousAgentCliJob', target, { type: target.type });

/** Query a heterogeneous CLI's model catalog on the device that will execute it. */
export async function listHeterogeneousAgentModels(
  getClient: DeviceClientGetter,
  params: {
    args?: string[];
    command?: string;
    cwd?: string;
    deviceId: string;
    env?: Record<string, string>;
    timeout?: number;
    type: ListHeterogeneousAgentModelsParams['type'];
    userId: string;
    workspaceId?: string;
  },
): Promise<HeterogeneousAgentModelCatalog> {
  const { args, command, cwd, deviceId, env, timeout = 20_000, type, userId, workspaceId } = params;
  const client = getClient();
  const unavailable = (message: string): HeterogeneousAgentModelCatalog => ({
    error: { code: 'device_unavailable', message },
    status: 'error',
    updatedAt: Date.now(),
  });
  if (!client) return unavailable('Device gateway is not configured');

  try {
    const result = await client.invokeRpc<HeterogeneousAgentModelCatalog>(
      { deviceId, timeout, userId, workspaceId },
      {
        method: 'listHeterogeneousAgentModels',
        params: { args, command, cwd, env, type },
      },
    );

    if (!result.success || !result.data) {
      const message = result.error || 'The device did not return a model catalog';
      const unsupported =
        message.includes('does not support heterogeneous agent model discovery') ||
        message.includes('Unknown device RPC method');
      log('listHeterogeneousAgentModels: failed for deviceId=%s — %s', deviceId, message);
      return {
        error: { code: unsupported ? 'unsupported_client' : 'device_unavailable', message },
        status: 'error',
        updatedAt: Date.now(),
      };
    }

    return result.data;
  } catch (error) {
    log('listHeterogeneousAgentModels: error for deviceId=%s — %O', deviceId, error);
    return unavailable(error instanceof Error ? error.message : 'Device model discovery failed');
  }
}

export async function dispatchAgentRun(
  getClient: DeviceClientGetter,
  params: {
    /** Sanitized agent-configured env vars; see `AgentRunRequestMessage.agentEnv`. */
    agentEnv?: Record<string, string>;
    agentId?: string;
    agentType: HeterogeneousAgentType;
    assistantMessageId: string;
    /** Resolved `lh hetero exec` wrapper args. */
    args?: string[];
    /** See `AgentRunRequestMessage.brainExec`. */
    brainExec?: HeteroBrainExecTarget;
    /** See `AgentRunRequestMessage.builtinTools`. */
    builtinTools?: HeteroBuiltinTools;
    /** See `AgentRunRequestMessage.callerTools`. */
    callerTools?: HeteroCallerTool[];
    /** Claude Code account the device must spawn on; see the request message. */
    claudeAccountRouting?: ClaudeCodeAccountRouting;
    /** Codex account the device must run on; see the request message. */
    codexAccountRouting?: SubscriptionAccountRouting;
    /** Claude Code launch source forwarded to the device; see the request message. */
    claudeCodeEntrypoint?: string;
    /** Restricts the run to connections of these clients; omitted means any client. */
    clientKinds?: DeviceClient[];
    /** Codex Plan switch, forwarded into the `lh hetero exec` envelope. */
    collaborationMode?: CodexCollaborationMode;
    /** Redeemed by a managed device for the run's credentials; see the request message. */
    credentialTicket?: string;
    cwd?: string;
    /** See `AgentRunRequestMessage.denyToolPermissions`. */
    denyToolPermissions?: boolean;
    deviceId?: string;
    /** See `AgentRunRequestMessage.handTools`. */
    handTools?: HeteroHandToolsMode;
    /** Image attachments forwarded to the device as fetchable (signed) URLs. */
    imageList?: Array<{ id?: string; url: string }>;
    jwt: string;
    operationId: string;
    permissionMode?: HeteroPermissionMode;
    prompt: string;
    resumeFallbackSystemContext?: string;
    resumeSessionId?: string;
    /** Credential for this run only; see the request message. Never log it. */
    runCredential?: AgentRunCredential;
    /** See `AgentRunRequestMessage.runtimePrompt`. */
    runtimePrompt?: 'none';
    systemContext?: string;
    /** Appended to the agent's own system prompt; see the request message. */
    systemPrompt?: string;
    topicId: string;
    userId: string;
    workspaceId?: string;
    /** Topic/run workspace forwarded to the device for hetero ingest. */
    ingestWorkspaceId?: string;
  },
): Promise<{ error?: string; errorData?: DeviceUnavailableErrorData; success: boolean }> {
  const client = getClient();
  if (!client) return { error: 'GATEWAY_NOT_CONFIGURED', success: false };

  try {
    return await client.dispatchAgentRun(params);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('dispatchAgentRun: error — %s', message);
    return { error: message, success: false };
  }
}

export async function executeToolCall(
  getClient: DeviceClientGetter,
  params: {
    clientKinds?: DeviceClient[];
    /** Lets the device report this call's final result later; see `buildShellCompletion`. */
    completion?: GatewayToolCallCompletion;
    deviceId: string;
    operationId?: string;
    userId: string;
    workspaceId?: string;
  },
  toolCall: { apiName: string; arguments: string; identifier: string },
  timeout = 30_000,
): Promise<DeviceToolCallResult> {
  const client = getClient();
  if (!client) {
    return {
      content: 'Device Gateway is not configured',
      error: 'GATEWAY_NOT_CONFIGURED',
      success: false,
    };
  }

  log(
    'executeToolCall: operationId=%s, userId=%s, deviceId=%s, tool=%s/%s',
    params.operationId ?? 'N/A',
    params.userId,
    params.deviceId,
    toolCall.identifier,
    toolCall.apiName,
  );

  try {
    return await client.executeToolCall({ ...params, timeout }, toolCall);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('executeToolCall: error — %s', message);
    // Backstop for anything the http client did not already describe. A raw
    // `TimeoutError` / driver message here reads to the model as if the tool
    // itself blew up; name the failing hop and its recovery instead.
    const failure = describeGatewayRequestFailure(error, 'tool call');
    return { content: failure.content, error: failure.error, success: false };
  }
}

/**
 * Tunnel an MCP tool call to a connected device, for MCP servers only the
 * device can reach: stdio (the cloud can't spawn the user's local binary)
 * and localhost / LAN HTTP endpoints (the cloud's fetch can't reach them).
 * The connection params are forwarded so the device runs the call locally.
 */
export async function executeMcpCall(
  getClient: DeviceClientGetter,
  mcpCall: {
    apiName: string;
    arguments: string;
    /** Which of the device's clients runs the call (see `resolveMcpClientKinds`). */
    clientKinds?: DeviceClient[];
    deviceId: string;
    identifier: string;
    params: GatewayMcpParams;
    userId: string;
    workspaceId?: string;
  },
  timeout = 30_000,
): Promise<DeviceToolCallResult> {
  const client = getClient();
  if (!client) {
    return {
      content: 'Device Gateway is not configured',
      error: 'GATEWAY_NOT_CONFIGURED',
      success: false,
    };
  }

  log(
    'executeMcpCall: userId=%s, deviceId=%s, mcp=%s/%s',
    mcpCall.userId,
    mcpCall.deviceId,
    mcpCall.identifier,
    mcpCall.apiName,
  );

  try {
    return await client.executeMcpCall({ ...mcpCall, timeout });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('executeMcpCall: error — %s', message);
    const failure = describeGatewayRequestFailure(error, 'tool call');
    return { content: failure.content, error: failure.error, success: false };
  }
}

/**
 * List an MCP server's tools on a connected device, for servers only the device
 * can reach (stdio, its network, or set to connect through it): the cloud can't
 * connect to them to install or refresh the tool list. The tools come back as
 * the server's `tools/list` returned them.
 *
 * Throws with a reason the user can act on: no gateway, a client too old to
 * list MCP tools, or the device's own error.
 */
export async function listMcpTools(
  getClient: DeviceClientGetter,
  params: {
    /** Which of the device's clients lists them (see `resolveMcpClientKinds`). */
    clientKinds?: DeviceClient[];
    deviceId: string;
    mcpApps?: boolean;
    params: GatewayMcpParams;
    timeout?: number;
    userId: string;
    workspaceId?: string;
  },
): Promise<McpTool[]> {
  const {
    clientKinds,
    deviceId,
    mcpApps,
    params: connection,
    timeout = 30_000,
    userId,
    workspaceId,
  } = params;
  const client = getClient();
  if (!client) throw new Error('Device gateway is not configured');

  log('listMcpTools: userId=%s, deviceId=%s, mcp=%s', userId, deviceId, connection.name);

  let result: Awaited<ReturnType<typeof client.invokeRpc<McpTool[]>>>;
  try {
    result = await client.invokeRpc<McpTool[]>(
      { clientKinds, deviceId, timeout, userId, workspaceId },
      { method: 'listMcpTools', params: { mcpApps, params: connection } },
    );
  } catch (error) {
    log('listMcpTools: transport error for deviceId=%s — %O', deviceId, error);
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Couldn't reach your device to list this MCP server's tools (${reason}). Make sure the desktop app or \`lh connect\` is running and connected, then try again.`,
      { cause: error },
    );
  }

  if (!result.success || !Array.isArray(result.data)) {
    const message = result.error || 'The device did not return a tool list';
    log('listMcpTools: failed for deviceId=%s — %s', deviceId, message);
    if (message.includes('Unknown device RPC method')) {
      throw new Error(
        'The app on this device is too old to list MCP tools. Update the desktop app or the `lh` CLI, then try again.',
      );
    }
    throw new Error(message);
  }

  return result.data;
}

/**
 * Read an MCP Apps `ui://` resource on the device that ran the tool, for a
 * view the chat renders from a result relayed from there (a stdio or
 * local-network server the cloud can't reach). Read on the client the calls
 * run on (`clientKinds`), so a stdio server serves its view from the process
 * its tool calls use.
 *
 * Throws with a reason: no gateway, a client too old to serve views, or the
 * device's own error.
 */
export async function readMcpUiResource(
  getClient: DeviceClientGetter,
  params: {
    clientKinds?: DeviceClient[];
    deviceId: string;
    params: GatewayMcpParams;
    timeout?: number;
    uri: string;
    userId: string;
    workspaceId?: string;
  },
): Promise<ReadResourceResult> {
  const { clientKinds, deviceId, params: connection, timeout = 30_000, uri, userId } = params;
  const client = getClient();
  if (!client) throw new Error('Device gateway is not configured');

  log('readMcpUiResource: userId=%s, deviceId=%s, mcp=%s', userId, deviceId, connection.name);

  const result = await client.invokeRpc<ReadResourceResult>(
    { clientKinds, deviceId, timeout, userId, workspaceId: params.workspaceId },
    { method: 'readMcpUiResource', params: { params: connection, uri } },
  );
  if (!result.success || !result.data) {
    const message = result.error || 'The device did not return the view';
    log('readMcpUiResource: failed for deviceId=%s — %s', deviceId, message);
    if (message.includes('Unknown device RPC method')) {
      throw new Error(
        'The app on this device is too old to show interactive views. Update the desktop app or the `lh` CLI, then try again.',
      );
    }
    throw new Error(message);
  }
  return result.data;
}

export async function executeMessageApi(
  getClient: DeviceClientGetter,
  params: { deviceId: string; userId: string; workspaceId?: string },
  api: { apiName: string; payload: Record<string, unknown>; platform: string },
  timeout = 30_000,
): Promise<DeviceMessageApiResult> {
  const client = getClient();
  if (!client) {
    return {
      content: 'Device Gateway is not configured',
      error: 'GATEWAY_NOT_CONFIGURED',
      success: false,
    };
  }

  log(
    'executeMessageApi: userId=%s, deviceId=%s, api=%s/%s',
    params.userId,
    params.deviceId,
    api.platform,
    api.apiName,
  );

  try {
    return await client.executeMessageApi(
      {
        deviceId: params.deviceId,
        timeout,
        userId: params.userId,
        workspaceId: params.workspaceId,
      },
      api,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('executeMessageApi: error — %s', message);
    return { content: `Device message API error: ${message}`, error: message, success: false };
  }
}
