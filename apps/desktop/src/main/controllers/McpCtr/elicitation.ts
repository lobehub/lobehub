import {
  createProducerElicitationHost,
  type McpInvocationRegistry,
  type McpProducerServer,
  runProducedMcpCall,
} from '@lobechat/device-mcp';
import type { McpElicitationHost } from '@lobechat/mcp-elicitation';
import type { McpElicitationCall } from '@lobechat/mcp-elicitation/types';
import { toRecord } from '@lobechat/utils/object';
import type { ElicitResult } from '@modelcontextprotocol/client';

import { createLogger } from '@/utils/logger';

import type { McpCompletionDelivery } from '../mcpCompletionDelivery';
import type RemoteServerConfigCtr from '../RemoteServerConfigCtr';

const logger = createLogger('controllers:McpCtr');
type NativeMcpConfig = Pick<
  RemoteServerConfigCtr,
  'getRemoteServerUrl' | 'getAccessToken' | 'getDesktopBootstrapIdentity'
>;
interface NativeMcpResult {
  content: string;
  state: unknown;
  success: boolean;
}
interface NativeMcpOwner {
  serverUrl: string;
  userId: string;
}

export async function relayNativeMcpResult(
  config: NativeMcpConfig,
  elicitation: McpElicitationCall | undefined,
  result: NativeMcpResult,
  owner: NativeMcpOwner,
  resolveDeviceId: () => Promise<string | undefined>,
) {
  if (!elicitation?.relayResult) return true;
  const [serverUrl, token] = await Promise.all([
    config.getRemoteServerUrl(),
    config.getAccessToken(),
  ]);
  if (!serverUrl || !token) throw new Error('MCP completion has no authenticated server');
  if (
    (await config.getRemoteServerUrl()) !== owner.serverUrl ||
    config.getDesktopBootstrapIdentity().userId !== owner.userId
  )
    return false;
  // This callback outlives the renderer's markLocalView. Stamp the same local
  // identity here, before the receipt is published, without mutating the tool result.
  const state = toRecord(result.state);
  const view = toRecord(state?.mcpApp);
  if (state && view) {
    const deviceId = await resolveDeviceId();
    const { mcpApp: _view, ...rest } = state;
    result = {
      ...result,
      state: { ...rest, ...(deviceId && { mcpApp: { ...view, deviceId } }) },
    };
  }
  const response = await fetch(`${serverUrl}/trpc/lambda/mcpElicitation.producerResult`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Oidc-Auth': token,
      ...(elicitation.workspaceId && { 'X-Workspace-Id': elicitation.workspaceId }),
    },
    body: JSON.stringify({
      json: { identity: elicitation.identity, delegation: elicitation.delegation, result },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 408 &&
      response.status !== 429
    ) {
      logger.warn(`MCP completion authorization ended: HTTP ${response.status}`);
      return false;
    }
    throw new Error(`MCP completion relay failed: HTTP ${response.status}`);
  }
  return true;
}

/**
 * The server's `mcpElicitation` procedures, reached with this desktop's login.
 * Every request first checks that the login the invocation began under is
 * still the one signed in.
 */
function createNativeMcpProducerServer(
  config: NativeMcpConfig,
  elicitation: McpElicitationCall,
  owner?: NativeMcpOwner,
): McpProducerServer {
  const post = async (procedure: string, json: unknown, signal: AbortSignal) => {
    const [serverUrl, token] = await Promise.all([
      config.getRemoteServerUrl(),
      config.getAccessToken(),
    ]);
    if (!serverUrl || !token)
      throw new Error('MCP elicitation requires an authenticated LobeHub server');
    if (
      owner &&
      (serverUrl !== owner.serverUrl ||
        config.getDesktopBootstrapIdentity().userId !== owner.userId)
    )
      throw new Error('MCP producer login changed');
    return fetch(`${serverUrl}/trpc/lambda/mcpElicitation.${procedure}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Oidc-Auth': token,
        ...(elicitation.workspaceId && { 'X-Workspace-Id': elicitation.workspaceId }),
      },
      body: JSON.stringify({ json }),
      signal,
    });
  };
  return {
    beginProducer: async (input, signal) => {
      const response = await post('beginProducer', input, signal);
      const body = (await response.json()) as {
        result?: { data?: { json?: { claimed?: boolean; initiatorUserId?: string } } };
      };
      return response.ok ? (body.result?.data?.json ?? {}) : {};
    },
    requestInput: async (input, signal) => {
      const response = await post('legacyRequest', input, signal);
      const body = (await response.json()) as {
        error?: unknown;
        result?: { data?: { json?: ElicitResult } };
      };
      if (!response.ok || !body.result?.data?.json)
        throw new Error('MCP elicitation could not be delivered to this conversation');
      return body.result.data.json;
    },
  };
}

/** Uses controller-owned invocation and delivery registries, never module-global state. */
export async function runNativeMcpElicitation({
  config,
  elicitation,
  fingerprint,
  producerId,
  invocations,
  completions,
  execute,
  relay,
}: {
  config: NativeMcpConfig;
  elicitation: McpElicitationCall;
  fingerprint: string;
  producerId: string;
  invocations: McpInvocationRegistry;
  completions: McpCompletionDelivery;
  execute: (owner: NativeMcpOwner) => Promise<NativeMcpResult>;
  relay: (result: NativeMcpResult, owner: NativeMcpOwner) => Promise<boolean>;
}) {
  const userId = config.getDesktopBootstrapIdentity().userId;
  if (!userId) throw new Error('MCP elicitation requires an authenticated user');
  const serverUrl = await config.getRemoteServerUrl();
  if (!serverUrl) throw new Error('MCP invocation has no server');
  const owner = { userId, serverUrl };
  const token = await config.getAccessToken();
  if (!token) throw new Error('MCP invocation has no authenticated server');
  return runProducedMcpCall({
    call: elicitation,
    execute: () => execute(owner),
    fingerprint,
    invocations,
    onSettled: (result, key) => {
      if (!elicitation.relayResult) return;
      void completions
        .deliver(key, elicitation.deadline + 60_000, () => relay(result, owner))
        .catch((error) => logger.warn('MCP completion delivery stopped', error));
    },
    producerId,
    scope: serverUrl,
    server: createNativeMcpProducerServer(config, elicitation, owner),
  });
}

export function createNativeMcpElicitationHost(
  config: NativeMcpConfig,
  elicitation: McpElicitationCall | undefined,
  owner?: NativeMcpOwner,
  cancelOn?: AbortSignal,
): McpElicitationHost | undefined {
  return elicitation
    ? createProducerElicitationHost(
        elicitation,
        createNativeMcpProducerServer(config, elicitation, owner),
        { cancelOn },
      )
    : undefined;
}
