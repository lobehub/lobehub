import { randomUUID } from 'node:crypto';

import type {
  ListedMcpServerTool,
  ListMcpToolsParams,
  McpUiResource,
  ReadMcpUiResourceParams,
} from '@lobechat/device-control';
import type { GatewayMcpParams } from '@lobechat/device-gateway-client';
import type {
  DeviceMcpPreflightError,
  DeviceMcpRuntime,
  McpCallOptions,
  MCPClientParams,
  McpInvocationRegistry,
  McpMediaUploader,
  McpToolOutput,
} from '@lobechat/device-mcp';
import { resolveUserSpawnPath } from '@lobechat/heterogeneous-agents/resolveCliCommand';

import { createLambdaClient } from '../api/client';
import { log } from '../utils/logger';
import { uploadFileBuffer } from '../utils/uploadLocalFile';
import { canRelayMcpElicitation, createCliMcpProducerServer } from './mcpElicitation';

type ToolAuth = Parameters<typeof createLambdaClient>[0];
type McpElicitationCall = NonNullable<GatewayMcpParams['elicitation']>;

export interface DeviceMcpCall {
  apiName: string;
  arguments: string;
  /**
   * Aborts once the gateway connection that delivered the call is lost: the
   * result can no longer reach the server, so questions the call is waiting on
   * end with `cancel`.
   */
  cancelOn?: AbortSignal;
  expectedSchema?: Record<string, unknown>;
  params: GatewayMcpParams;
  requireReadOnly?: boolean;
  roots?: () => Promise<Array<{ uri: string }>>;
  singleDispatch?: boolean;
  timeout?: number;
  workspaceId?: string;
}

export interface DeviceMcpCallResult {
  content: string;
  error?: string;
  preflightFailure?: DeviceMcpPreflightError['reason'];
  state?: unknown;
  success: boolean;
  toolReportedError?: boolean;
}

let runtime: Promise<DeviceMcpRuntime> | undefined;
/** This process's identity as the producer of the interactive calls it runs. */
const producerId = randomUUID();
/** Interactive calls under way, so a redelivered one joins its run. */
let invocations: McpInvocationRegistry | undefined;
/** The resolved runtime, so a synchronous exit path can still tear it down. */
let runtimeInstance: DeviceMcpRuntime | undefined;
/** Read per upload: the device's credentials may be refreshed mid-session. */
let currentToolAuth: () => ToolAuth | undefined = () => undefined;

const uploadResultMedia =
  (getAuth: () => ToolAuth | undefined, workspaceId?: string): McpMediaUploader =>
  async ({ buffer, filename, mimeType }) => {
    const auth = getAuth();
    if (!auth) return;
    const file = await uploadFileBuffer(createLambdaClient(auth, workspaceId), {
      buffer,
      fileName: filename,
      fileType: mimeType,
    });
    return (file as { url?: string })?.url;
  };

const getRuntime = () => {
  // Lazy: the MCP SDK and the runtime load only once a device runs an MCP call.
  runtime ??= import('@lobechat/device-mcp').then(({ DeviceMcpRuntime }) => {
    runtimeInstance = new DeviceMcpRuntime({
      clientName: 'lobehub-cli-mcp-client',
      // An uploaded block's key is already the file's URL.
      getMediaUrl: async (url) => url,
      logger: { error: (message) => log.debug(message), warn: (message) => log.debug(message) },
      uploadMedia: uploadResultMedia(() => currentToolAuth()),
    });
    return runtimeInstance;
  });
  return runtime;
};

/**
 * A service manager (launchd / systemd) starts the daemon with a minimal PATH,
 * where `npx` / `uvx` / nvm binaries are missing. Spawn stdio servers with the
 * user's login-shell PATH, as the desktop app does, unless the connector set
 * its own PATH.
 */
const toClientParams = async (
  params: GatewayMcpParams | ReadMcpUiResourceParams['params'],
): Promise<MCPClientParams> => {
  if (params.type === 'http') {
    return {
      ...(params.protocolVersion && { protocolVersion: params.protocolVersion }),
      ...(params.transport && { transport: params.transport }),
      auth: params.auth,
      headers: params.headers,
      name: params.name,
      type: 'http',
      url: params.url,
    };
  }

  const env = params.env ?? {};
  const spawnPath = env.PATH === undefined ? await resolveUserSpawnPath() : undefined;
  return {
    ...(params.protocolVersion && { protocolVersion: params.protocolVersion }),
    args: params.args ?? [],
    command: params.command,
    env: spawnPath ? { ...env, PATH: spawnPath } : params.env,
    name: params.name,
    type: 'stdio',
  };
};

/**
 * Run a call during which the MCP server may ask the person a question (MCP
 * elicitation), in the conversation the server says the call belongs to. The
 * session announces elicitation; each question goes to the server's
 * `mcpElicitation` procedures and its answer back to the MCP server, all
 * within the invocation's deadline. A redelivered call joins the run already
 * under way instead of running twice.
 */
const runInteractiveCall = async (
  mcp: DeviceMcpRuntime,
  call: DeviceMcpCall,
  params: MCPClientParams,
  options: McpCallOptions,
  elicitation: McpElicitationCall,
  auth: ToolAuth,
): Promise<McpToolOutput> => {
  const {
    createProducerElicitationHost,
    McpInvocationRegistry,
    mcpInvocationFingerprint,
    runProducedMcpCall,
  } = await import('@lobechat/device-mcp');
  const server = createCliMcpProducerServer(auth, elicitation.workspaceId);
  invocations ??= new McpInvocationRegistry();
  return runProducedMcpCall({
    call: elicitation,
    execute: () => {
      const timeoutMs = Math.max(1, elicitation.deadline - Date.now());
      return mcp.runTool(params, call.apiName, call.arguments, {
        ...options,
        interaction: {
          continuation: elicitation.continuation,
          host: createProducerElicitationHost(elicitation, server, { cancelOn: call.cancelOn }),
          signal: AbortSignal.timeout(timeoutMs),
        },
        timeoutMs,
      });
    },
    fingerprint: mcpInvocationFingerprint(params, call.apiName, call.arguments),
    invocations,
    producerId,
    scope: auth.serverUrl,
    server,
  });
};

/**
 * Run a tunneled MCP call on this machine — a stdio server, or an HTTP
 * endpoint only this machine's network reaches. Sessions are pooled across
 * calls (stateful stdio servers keep their state) for the life of the
 * connect process; {@link disposeDeviceMcp} ends them.
 */
export async function executeDeviceMcpCall(
  call: DeviceMcpCall,
  getToolAuth: () => ToolAuth | undefined,
): Promise<DeviceMcpCallResult> {
  if (!call.singleDispatch) currentToolAuth = getToolAuth;
  try {
    const mcp = await getRuntime();
    // A server that reads our `'apps'` MCP feature says how the call runs: a
    // view's call keeps its media inline and reaches only app-visible tools.
    const { fromApp, fromEntrypoint, mcpApps } = call.params.mcpCall ?? {};
    const params = await toClientParams(call.params);
    const options = {
      fromApp,
      fromEntrypoint,
      mcpApps,
      timeoutMs: call.timeout,
      ...(call.singleDispatch && {
        singleDispatch: {
          signal: call.cancelOn,
          expectedSchema: call.expectedSchema,
          ...(call.requireReadOnly && { requireReadOnly: true }),
          uploadMedia: uploadResultMedia(getToolAuth, call.workspaceId),
          ...(call.roots && { roots: call.roots }),
        },
      }),
    };
    const elicitation = call.params.elicitation;
    const auth = getToolAuth();
    const result =
      elicitation && canRelayMcpElicitation(auth)
        ? await runInteractiveCall(mcp, call, params, options, elicitation, auth)
        : await mcp.runTool(params, call.apiName, call.arguments, options);
    return {
      content: result.content,
      error: result.error?.message,
      state: result.state,
      ...(call.singleDispatch &&
        result.error?.name === 'MCPToolError' && { toolReportedError: true }),
      success: result.success,
    };
  } catch (error) {
    if (call.singleDispatch && runtimeInstance) {
      // Match the local class, never a remote error's name or message.
      const { DeviceMcpPreflightError } = await import('@lobechat/device-mcp');
      if (error instanceof DeviceMcpPreflightError)
        return { content: '', preflightFailure: error.reason, success: false };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { content: message, error: message, state: undefined, success: false };
  }
}

/**
 * List an MCP server's tools on this machine (the `listMcpTools` device RPC),
 * for a server the cloud must not connect to itself: an install, a tool
 * refresh or a connection test. Listed on the runtime the tunneled calls run
 * on, so a stdio server is listed on the session its calls then reuse.
 */
export async function listDeviceMcpTools({
  mcpApps,
  params,
}: ListMcpToolsParams): Promise<ListedMcpServerTool[]> {
  const mcp = await getRuntime();
  return mcp.listTools(await toClientParams(params), { mcpApps });
}

/**
 * Read an MCP Apps `ui://` resource on this machine (the `readMcpUiResource`
 * device RPC), for a view the chat renders from a result a tunneled call
 * produced here. Read on the session the view's calls reuse.
 */
export async function readDeviceMcpUiResource({
  params,
  uri,
}: ReadMcpUiResourceParams): Promise<McpUiResource> {
  const mcp = await getRuntime();
  return (await mcp.readUiResource(await toClientParams(params), uri)) as McpUiResource;
}

/**
 * Disconnect every pooled MCP session so no stdio server outlives the process.
 * Every disconnect starts synchronously, so an exit path that cannot await
 * (connect's `cleanup()` right before `process.exit`) still closes each
 * server's stdin; awaiting the result waits for the teardowns to settle.
 */
export async function disposeDeviceMcp(): Promise<void> {
  const instance = runtimeInstance;
  runtime = undefined;
  runtimeInstance = undefined;
  // `dispose()` starts every disconnect before its first await, so this call
  // is already under way when an un-awaited caller moves on.
  await instance?.dispose();
}
