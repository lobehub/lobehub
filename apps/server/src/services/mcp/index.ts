import { createHash } from 'node:crypto';

import { isDesktop } from '@lobechat/const';
import {
  getMcpAppEntrypoints,
  getMcpServerFingerprint,
  isMcpThreadEntrypoint,
  lacksUiResourceMeta,
  partitionMcpToolsForViews,
  resolveMcpUiToolMeta,
  withListingUiMeta,
} from '@lobechat/const/mcpApp';
import {
  McpCallNotStartedError,
  type McpElicitationContinuation,
  type McpElicitationHost,
  McpInputRequiredError,
} from '@lobechat/mcp-elicitation';
import {
  type CheckMcpInstallResult,
  ConnectorErrorCode,
  type CustomPluginMetadata,
  type LobeChatPluginApi,
  type ToolManifest,
  type ToolManifestSettings,
} from '@lobechat/types';
import { safeParseJSON } from '@lobechat/utils';
import { withMcpStructuredContent } from '@lobechat/utils/mcpModelResult';
import { getMcpServerDescription } from '@lobechat/utils/mcpServerDescription';
import { type DeploymentOption } from '@lobehub/market-sdk';
import { ProtocolError, SdkError, SdkErrorCode } from '@modelcontextprotocol/client';
import { TRPCError } from '@trpc/server';
import retry from 'async-retry';
import debug from 'debug';

import {
  type HttpMCPClientParams,
  type McpAppToolState,
  type MCPClientOptions,
  type MCPClientParams,
  type McpPrompt,
  type McpResource,
  type McpTool,
  type StdioMCPParams,
} from '@/libs/mcp';
import { MCPClient } from '@/libs/mcp';
import type { McpDispatch } from '@/libs/mcp/catalog';
import type { McpSubscribeEventParams, McpUnsubscribeEventParams } from '@/libs/mcp/events/schema';
import { isToolVisibleToModel } from '@/libs/mcp/mcpApp';
import type { McpInspection } from '@/libs/mcp/protocol';
import {
  getMCPConnectionErrorType,
  getMCPErrorLogMetadata,
  getMCPLogOrigin,
} from '@/libs/mcp/utils';

import {
  contentBlocksToString,
  type McpResultImage,
  type ProcessContentBlocksFn,
  toMcpResultState,
} from './contentProcessor';
import { mcpSystemDepsCheckService } from './deps';
import { prepareModelCall } from './durable';
import { McpSessionPool } from './sessionPool';

const log = debug('lobe-mcp:service');

interface MCPConnectionLogMetadata {
  origin?: string;
  type: MCPClientParams['type'];
}

/**
 * MCP Tool call raw result type
 */
export interface MCPToolCallRawResult {
  content: any[];
  isError?: boolean;
}

/**
 * MCP Tool call processed result type
 */
export interface MCPToolCallProcessedResult {
  content: string;
  error?: Error;
  state: {
    content: any[];
    /** Uploaded image blocks, for vision models (see `uploadedImagesOf`). */
    images?: McpResultImage[];
    isError?: boolean;
    mcpApp?: McpAppToolState;
  };
  success: boolean;
}

// Removed MCPConnection interface as it's no longer needed

/** A structured MCP connection error (`MCPError.data.type`) as the TRPCError callers see. */
const toMCPConnectionTRPCError = (error: unknown, message: string) => {
  const type = getMCPConnectionErrorType(error);
  return new TRPCError({
    cause: error,
    code:
      // These credentials belong to the upstream MCP, not the signed-in
      // LobeHub user. A 401 here would trigger the client's global logout.
      type === 'AUTHORIZATION_ERROR'
        ? 'FORBIDDEN'
        : // The configured URL is refused by policy. Not a 403: clients read a
          // 403 as "you may not modify this connector" and drop the reason.
          type === 'SSRF_BLOCKED'
          ? 'BAD_REQUEST'
          : type === 'INITIALIZATION_TIMEOUT'
            ? 'TIMEOUT'
            : 'SERVICE_UNAVAILABLE',
    message,
  });
};

/**
 * The LobeHub account a cached MCP session belongs to. A session carries
 * server-side state (`Mcp-Session-Id`), so it is only reused for the same
 * user and workspace, even when the connection params are identical.
 */
export interface McpSessionOwner {
  /** Absent only for a call made without a signed-in user. */
  userId?: string | null;
  workspaceId?: string | null;
}

type ClientCacheOptions = MCPClientOptions & { owner: McpSessionOwner; scope?: string };

const isMcpToolFailure = (error: unknown): error is ProtocolError | SdkError =>
  ProtocolError.isInstance(error) ||
  (SdkError.isInstance(error) &&
    (error.code === SdkErrorCode.RequestTimeout || error.code === SdkErrorCode.ConnectionClosed));

/** The server no longer knows this session and has not run the operation. */
const canRunOnFreshSession = (error: unknown) =>
  (error instanceof McpCallNotStartedError && error.retryable) ||
  (error as Error).message === 'NoValidSessionId';

const isDeadSession = (error: unknown) =>
  canRunOnFreshSession(error) ||
  (SdkError.isInstance(error) && error.code === SdkErrorCode.ConnectionClosed);

export class MCPService {
  // Store instances of the custom MCPClient, keyed by serialized MCPClientParams
  private clients = new McpSessionPool();

  /**
   * Process MCP tool call result with content blocks processing
   * This is a common utility method that can be used by both internal MCP calls and external services (e.g., Composio)
   */
  static async processToolCallResult(
    result: MCPToolCallRawResult,
    processContentBlocksFn?: ProcessContentBlocksFn,
  ): Promise<MCPToolCallProcessedResult> {
    // Process content blocks (upload images, etc.)

    const newContent =
      result.isError || !processContentBlocksFn
        ? result.content
        : await processContentBlocksFn(result.content);

    // Convert content blocks to string
    const content = contentBlocksToString(newContent);

    const state = toMcpResultState(result, newContent);

    return {
      content,
      ...(result.isError ? { error: { message: content, name: 'MCPToolError' } } : {}),
      state,
      success: result.isError !== true,
    };
  }

  /**
   * Keep MCP logs allowlist-only so future connection fields cannot silently expose credentials.
   */
  private getConnectionLogMetadata = (params: MCPClientParams): MCPConnectionLogMetadata => {
    if (params.type === 'http') {
      return { origin: getMCPLogOrigin(params.url), type: params.type };
    }

    return { type: params.type };
  };

  /**
   * Run an MCP operation with automatic session re-establishment.
   *
   * When the remote MCP server restarts, the cached client keeps sending the
   * stale session id and the server rejects it (`-32000 / No valid session ID
   * provided`), surfaced by MCPClient as a `NoValidSessionId` error. On that
   * error we discard the cached client and retry, so the next attempt
   * re-initializes a fresh session transparently. Any other error bails
   * immediately as a TRPCError without retrying, and keeps the session unless
   * its connection is closed.
   */
  private async withSessionRetry<T>(
    params: MCPClientParams,
    operationName: string,
    operation: (client: MCPClient) => Promise<T>,
    { mcpApps = false, mcpEvents = false, owner, scope = 'metadata' }: ClientCacheOptions,
  ): Promise<T> {
    const connection = this.getConnectionLogMetadata(params);

    return retry(
      async (bail, attemptNumber) => {
        // Skip cache on retry attempts to drop the stale (dead) session
        const skipCache = attemptNumber > 1;
        const operationLog = { attempt: attemptNumber, connection, operation: operationName };
        log('MCP operation attempt: %O', operationLog);

        try {
          // Keep getClient inside the guarded block: a client initialization
          // failure (bad URL/token, stdio spawn error) is NOT a stale-session
          // error, so it must bail immediately instead of retrying — otherwise
          // we'd repeat auth attempts / respawn stdio commands needlessly.
          const client = await this.getClient(params, skipCache, {
            mcpApps,
            mcpEvents,
            owner,
            scope,
          });
          let retire = false;
          try {
            return await operation(client);
          } catch (error) {
            // Forget *this* connection before retry; another caller may already
            // be using its replacement when the retry is scheduled.
            retire = isDeadSession(error);
            throw error;
          } finally {
            this.clients.release(client, retire);
          }
        } catch (error) {
          if (error instanceof McpInputRequiredError) {
            bail(error);
            return undefined as T;
          }
          // Only retry for NoValidSessionId errors
          if (!canRunOnFreshSession(error)) {
            console.error('MCP operation failed:', {
              ...operationLog,
              error: getMCPErrorLogMetadata(error),
            });
            bail(
              error instanceof TRPCError
                ? error
                : // A cached session can still be refused later (the host now
                  // resolves elsewhere): keep its structured error, not a 500.
                  getMCPConnectionErrorType(error) === 'SSRF_BLOCKED'
                  ? toMCPConnectionTRPCError(error, (error as Error).message)
                  : new TRPCError({
                      cause: error,
                      code: 'INTERNAL_SERVER_ERROR',
                      message: `Error ${operationName} from MCP server: ${(error as Error).message}`,
                    }),
            );
            // After bail() the promise is already rejected; return (do NOT throw)
            // so async-retry does not schedule another attempt.
            return undefined as T;
          }
          throw error; // rethrow to trigger retry with a fresh session
        }
      },
      { maxRetryTime: 1000, minTimeout: 100, retries: 3 },
    );
  }

  // --- MCP Interaction ---

  // listTools now accepts MCPClientParams
  async listTools(params: MCPClientParams, owner: McpSessionOwner): Promise<LobeChatPluginApi[]> {
    return this.withSessionRetry(
      params,
      'listing tools',
      async (client) => {
        const result = await client.listTools();
        log(`Tools listed successfully, result count: %d`, result.length);
        return this.transformMCPToolToLobeAPI(result);
      },
      { owner },
    );
  }

  // listTools now accepts MCPClientParams
  async listRawTools(
    params: MCPClientParams,
    /**
     * List on a session that announces MCP Apps (the user's `mcp_apps` flag):
     * a server may list the tools only its views call just to such a client.
     */
    {
      mcpApps = false,
      mcpEvents = false,
      owner,
      refreshCatalog = false,
    }: MCPClientOptions & { owner: McpSessionOwner; refreshCatalog?: boolean },
  ): Promise<McpTool[]> {
    return this.withSessionRetry(
      params,
      'listing tools',
      async (client) => {
        const result = await client.listTools({ refreshCatalog });
        log(`Tools listed successfully, result count: %d`, result.length);
        return result;
      },
      { mcpApps, mcpEvents, owner },
    );
  }

  async getEventsCapability(
    params: MCPClientParams,
    { mcpApps = false, mcpEvents = true, owner }: MCPClientOptions & { owner: McpSessionOwner },
  ) {
    return this.withSessionRetry(
      params,
      'reading events capability',
      async (client) => client.getEventsCapability(),
      { mcpApps, mcpEvents, owner },
    );
  }

  async listEvents(
    params: MCPClientParams,
    { mcpApps = false, mcpEvents = true, owner }: MCPClientOptions & { owner: McpSessionOwner },
  ) {
    return this.withSessionRetry(params, 'listing events', (client) => client.listEvents(), {
      mcpApps,
      mcpEvents,
      owner,
    });
  }

  async subscribeEvent(
    params: MCPClientParams,
    input: McpSubscribeEventParams,
    { mcpApps = false, mcpEvents = true, owner }: MCPClientOptions & { owner: McpSessionOwner },
  ) {
    return this.withSessionRetry(
      params,
      'subscribing to event',
      (client) => client.subscribeEvent(input),
      { mcpApps, mcpEvents, owner },
    );
  }

  async unsubscribeEvent(
    params: MCPClientParams,
    input: McpUnsubscribeEventParams,
    { mcpApps = false, mcpEvents = true, owner }: MCPClientOptions & { owner: McpSessionOwner },
  ) {
    return this.withSessionRetry(
      params,
      'unsubscribing from event',
      (client) => client.unsubscribeEvent(input),
      { mcpApps, mcpEvents, owner },
    );
  }

  // A subscription owns its connection and notification handlers. Close on
  // every outcome, including client disconnect or protocol failure.
  async inspect(
    params: HttpMCPClientParams,
    query: McpInspection,
    owner: McpSessionOwner,
    caller?: AbortSignal,
  ) {
    if (
      !owner.userId ||
      params.type !== 'http' ||
      params.boundDevice ||
      params.connectVia === 'device'
    )
      throw new TRPCError({ code: 'FORBIDDEN' });
    const signal = AbortSignal.any([AbortSignal.timeout(20_000), ...(caller ? [caller] : [])]);
    const client = new MCPClient(params);
    try {
      await client.initialize({ signal });
      return await client.inspect(query, signal);
    } finally {
      await client.disconnect().catch(() => {});
    }
  }

  // listResources now accepts MCPClientParams
  async listResources(params: MCPClientParams, owner: McpSessionOwner): Promise<McpResource[]> {
    return this.withSessionRetry(
      params,
      'listing resources',
      async (client) => {
        const result = await client.listResources();
        log(`Resources listed successfully, result count: %d`, result.length);
        return result;
      },
      { owner },
    );
  }

  // listPrompts now accepts MCPClientParams
  async listPrompts(params: MCPClientParams, owner: McpSessionOwner): Promise<McpPrompt[]> {
    return this.withSessionRetry(
      params,
      'listing prompts',
      async (client) => {
        const result = await client.listPrompts();
        log(`Prompts listed successfully, result count: %d`, result.length);
        return result;
      },
      { owner },
    );
  }

  /**
   * Read an MCP Apps `ui://` resource (the HTML a tool result renders with).
   * Only `ui://` URIs are allowed so this can't be used as a generic resource reader.
   * Uses the session that advertised MCP Apps, as the tool call that stored
   * the view did.
   */
  async readUiResource(params: MCPClientParams, uri: string, owner: McpSessionOwner) {
    if (!uri.startsWith('ui://')) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only ui:// resources can be read' });
    }

    return this.withSessionRetry(
      params,
      `reading resource "${uri}"`,
      async (client) => {
        const result = await client.readResource(uri);
        // A view's _meta.ui may be declared once, on its resources/list entry
        if (!lacksUiResourceMeta(result, true)) return result;

        return withListingUiMeta(result, uri, await client.listResources(), true);
      },
      { mcpApps: true, owner },
    );
  }

  // callTool now accepts an object with clientParams, toolName, argsStr, and processContentBlocks
  async callTool(options: {
    dispatch?: McpDispatch;
    argsStr: any;
    elicitation?: {
      host?: McpElicitationHost;
      continuation?: McpElicitationContinuation;
      signal?: AbortSignal;
      interactive?: boolean;
      timeoutMs?: number;
    };
    clientParams: MCPClientParams;
    /**
     * The call comes from an MCP App view (`tools/call`), not the model. Only
     * tools whose `_meta.ui.visibility` includes "app" run; others, and any
     * call while `mcpApps` is off, return a failed result without reaching the tool.
     */
    fromApp?: boolean;
    fromEntrypoint?: boolean;
    /**
     * Runtime flag `mcp_apps` for the calling user. On: the session advertises
     * MCP Apps and the result carries the tool's `ui://` view. Off: the call
     * runs as it did before MCP Apps, with no capability and no tool lookup.
     */
    mcpApps?: boolean;
    /** The account the call runs for; its MCP session is never shared with another. */
    owner: McpSessionOwner;
    processContentBlocks?: ProcessContentBlocksFn;
    toolName: string;
  }): Promise<any> {
    const {
      clientParams,
      fromApp = false,
      fromEntrypoint = false,
      mcpApps = false,
      toolName,
      argsStr,
      processContentBlocks: processContentBlocksFn,
    } = options;

    const args = fromEntrypoint ? {} : safeParseJSON(argsStr);

    const interaction = options.dispatch?.interaction;
    const binding = interaction
      ? createHash('sha256')
          .update(
            JSON.stringify([
              options.owner.userId,
              options.owner.workspaceId,
              this.serializeParams(clientParams),
              toolName,
            ]),
          )
          .digest('hex')
      : undefined;
    if (interaction?.resume && interaction.resume.binding !== binding)
      throw new Error('MCP credentials or endpoint changed');
    const run = async (client: MCPClient) => {
      log('Calling MCP tool: %s', toolName);

      if (options.dispatch) {
        options.dispatch.signal.throwIfAborted();
        const catalog = await client.listTools({ pinned: true, refreshCatalog: true });
        const call = await prepareModelCall(
          catalog,
          toolName,
          args,
          options.dispatch.expectedSchema,
          interaction,
          options.dispatch.requireReadOnly,
        );
        if (!call) {
          return { content: 'MCP tool unavailable or arguments no longer valid.', success: false };
        }
        options.dispatch.signal.throwIfAborted();
        const raw = await client.callTool(
          toolName,
          args,
          binding
            ? { ...options.dispatch, binding, interaction: call.interaction }
            : options.dispatch,
        );
        const result = call.project(raw);
        const processed = await MCPService.processToolCallResult(result, processContentBlocksFn);
        processed.content = withMcpStructuredContent(processed.content, result.structuredContent);
        if (
          mcpApps &&
          options.dispatch.onAppResult &&
          !result.isError &&
          processed.success &&
          clientParams.type === 'http'
        ) {
          const ui = resolveMcpUiToolMeta(
            catalog.find((tool) => tool.name === toolName)?._meta,
            true,
          );
          if (ui.resourceUri) {
            options.dispatch.onAppResult({
              content: raw.content,
              structuredContent: raw.structuredContent,
              ...('_meta' in raw && { _meta: raw._meta }),
              mcpApp: {
                resourceUri: ui.resourceUri,
                ...(ui.preferredModelDisplayMode && {
                  preferredModelDisplayMode: ui.preferredModelDisplayMode,
                }),
                server: await getMcpServerFingerprint(clientParams),
              },
            });
          }
        }
        return processed;
      }

      if (
        fromEntrypoint &&
        !(mcpApps && isMcpThreadEntrypoint(await client.getToolUiMeta(toolName)))
      ) {
        const message = 'This tool does not declare an enabled thread entrypoint.';
        return {
          content: message,
          state: { content: [{ text: message, type: 'text' }], isError: true },
          success: false,
        };
      }

      // Resolved before the call: a stale-session error here is retried by
      // withSessionRetry, which must never re-run a tool that already executed.
      if (
        !fromEntrypoint &&
        fromApp &&
        !(mcpApps && (await client.isToolCallableByApp(toolName)))
      ) {
        const message = `The tool "${toolName}" can't be called from an interactive view.`;
        return {
          content: message,
          state: { content: [{ text: message, type: 'text' }], isError: true },
          success: false,
        };
      }
      // A tool the server keeps from the model is its views' alone, even when
      // the model names it (e.g. from an earlier turn)
      if (
        !fromEntrypoint &&
        !fromApp &&
        mcpApps &&
        (await client.isToolHiddenFromModel(toolName))
      ) {
        const message = `The tool "${toolName}" can only be called from its interactive view.`;
        return {
          content: message,
          state: { content: [{ text: message, type: 'text' }], isError: true },
          success: false,
        };
      }
      const uiResourceUri = mcpApps ? await client.getToolUiResourceUri(toolName) : undefined;
      const preferredModelDisplayMode = uiResourceUri
        ? (await client.getToolUiMeta(toolName))?.preferredModelDisplayMode
        : undefined;

      try {
        // Delegate the call to the MCPClient instance
        const result = options.elicitation
          ? await client.callTool(toolName, args, options.elicitation)
          : await client.callTool(toolName, args);

        // Use the common processing method
        // A view gets the tool's own MCP result: its media stays base64 `data`,
        // not the uploaded URLs the chat stores
        const processedResult = await MCPService.processToolCallResult(
          result,
          fromApp || fromEntrypoint ? undefined : processContentBlocksFn,
        );

        // MCP Apps: let the chat UI know which `ui://` resource renders this
        // result, and from which server it may be read back
        if (uiResourceUri && !result.isError) {
          processedResult.state.mcpApp = {
            resourceUri: uiResourceUri,
            ...(preferredModelDisplayMode && { preferredModelDisplayMode }),
            server: await getMcpServerFingerprint(clientParams),
          };
        }

        log('MCP tool call completed: %O', {
          contentBlockCount: Array.isArray(processedResult.state.content)
            ? processedResult.state.content.length
            : 0,
          isError: processedResult.state.isError === true,
          toolName,
        });

        return processedResult;
      } catch (error) {
        // Session errors must bubble up so withSessionRetry can reconnect & retry
        if ((error as Error).message === 'NoValidSessionId') throw error;

        // Tool-level MCP errors are returned as a failed tool result, not thrown
        if (isMcpToolFailure(error)) {
          return {
            content: error.message,
            error,
            state: {
              content: [{ text: error.message, type: 'text' }],
              isError: true,
            },
            success: false,
          };
        }

        // Other errors propagate; withSessionRetry wraps them as a TRPCError
        throw error;
      }
    };

    if (options.dispatch) {
      // This grant already owns a durable dispatch. Do not reuse a previous
      // principal's session or reconnect/replay a possibly executed tool.
      if (clientParams.type !== 'http' || !options.owner.userId || fromApp || fromEntrypoint) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'This operation requires a direct authenticated MCP HTTP endpoint.',
        });
      }
      options.dispatch.signal.throwIfAborted();
      const client = new MCPClient(clientParams, {
        mcpApps,
        ...(interaction && { elicitationEnabled: true, tasksEnabled: true }),
      });
      try {
        await client.initialize({ signal: options.dispatch.signal });
        return await run(client);
      } finally {
        await client.disconnect().catch(() => {});
      }
    }
    return this.withSessionRetry(clientParams, `calling tool "${toolName}"`, run, {
      mcpApps,
      owner: options.owner,
      scope: `tool:${options.elicitation?.host ? 'elicitation' : 'plain'}`,
    });
  }

  // Private method to get or initialize a client based on parameters
  private async getClient(
    params: MCPClientParams,
    _skipCache = false,
    { mcpApps = false, mcpEvents = false, owner, scope = 'metadata' }: ClientCacheOptions,
  ): Promise<MCPClient> {
    // Every server caller (including connector sync and agent tool execution)
    // must enforce the same Desktop-only stdio boundary, even for cached clients.
    if (params.type === 'stdio' && !isDesktop) {
      throw new TRPCError({
        cause: { data: { code: ConnectorErrorCode.StdioDesktopOnly } },
        code: 'BAD_REQUEST',
        message: 'Stdio MCP type is not supported in web environment.',
      });
    }

    // A session announces its capabilities once, at initialize, so sessions
    // with and without MCP Apps are cached apart. It also keeps server-side
    // state, so each user and workspace gets its own.
    const ownerKey = JSON.stringify([owner.userId ?? null, owner.workspaceId ?? null]);
    const key = `${ownerKey}:${scope}:${this.serializeParams(params)}${mcpApps ? '#mcp-apps' : ''}${mcpEvents ? '#mcp-events' : ''}`;

    return this.clients.acquire(key, async () => {
      const connection = this.getConnectionLogMetadata(params);
      let client: MCPClient | undefined;
      try {
        client = new MCPClient(params, {
          mcpApps,
          mcpEvents,
          ...(scope.endsWith(':elicitation') && { elicitationEnabled: true }),
        });
        await client.initialize({
          onProgress: (progress) => {
            log(`New client initializing... ${progress.progress}/${progress.total}`);
          },
        }); // Initialization logic should be within MCPClient

        log('New MCP client initialized and cached: %O', connection);
        return client;
      } catch (error) {
        if (client) await Promise.resolve(client.disconnect()).catch(() => {});
        const errorLog = getMCPErrorLogMetadata(error);
        console.error('Failed to initialize MCP client:', { connection, error: errorLog });

        // Preserve complete error information, especially detailed stderr output
        const errorMessage = error instanceof Error ? error.message : String(error);

        if (typeof error === 'object' && !!error && 'data' in error) {
          throw toMCPConnectionTRPCError(error, errorMessage);
        }

        // Log detailed error information for debugging
        log('Detailed initialization error: %O', {
          connection,
          error: errorLog,
        });

        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: errorMessage, // Use complete error message directly
        });
      }
    });
  }

  // Custom serialization function to ensure consistent keys
  private serializeParams(params: MCPClientParams): string {
    const sortedKeys = Object.keys(params).sort();
    const sortedParams: Record<string, any> = {};

    // `args` keeps its order: it is the command line.
    for (const key of sortedKeys) {
      sortedParams[key] = (params as any)[key];
    }

    return createHash('sha256').update(JSON.stringify(sortedParams)).digest('hex');
  }

  async getStreamableMcpServerManifest(
    identifier: string,
    url: string,
    metadata: CustomPluginMetadata | undefined,
    auth:
      | {
          accessToken?: string;
          token?: string;
          type: 'none' | 'bearer' | 'oauth2';
        }
      | undefined,
    headers: Record<string, string> | undefined,
    /** Discover on a session that announces MCP Apps, so view-only tools are found too. */
    { mcpApps = false, owner }: { mcpApps?: boolean; owner: McpSessionOwner },
  ): Promise<ToolManifest> {
    const mcpParams = { name: identifier, type: 'http' as const, url };

    // Add authentication info to parameters if available
    if (auth) {
      (mcpParams as any).auth = auth;
    }

    // Add headers info to parameters if available
    if (headers) {
      (mcpParams as any).headers = headers;
    }

    const rawTools = await this.listRawTools(mcpParams, { mcpApps, owner });

    return this.buildStreamableMcpManifest(identifier, mcpParams, rawTools, metadata, { mcpApps });
  }

  /**
   * An HTTP MCP server's manifest from a tool list read elsewhere: on the
   * user's device, for a server this deployment can't reach itself. Built the
   * way {@link getStreamableMcpServerManifest} builds the listing it ran.
   */
  buildStreamableMcpManifest(
    identifier: string,
    mcpParams: HttpMCPClientParams | StdioMCPParams,
    rawTools: McpTool[],
    metadata?: CustomPluginMetadata,
    { mcpApps = false }: { mcpApps?: boolean } = {},
  ): ToolManifest {
    const tools = this.transformMCPToolToLobeAPI(rawTools, mcpApps);

    return {
      api: tools,
      identifier,
      ...this.toMcpAppsManifestFields(rawTools, mcpApps),
      // @ts-ignore
      mcpParams,
      meta: {
        avatar: metadata?.avatar || 'MCP_AVATAR',
        description:
          metadata?.description ||
          getMcpServerDescription(identifier, { tools }, { includeToolExample: true }),
        title: identifier,
      },
      // TODO: temporary
      type: 'mcp' as any,
    };
  }

  async getStdioMcpServerManifest(
    params: Omit<StdioMCPParams, 'type'>,
    metadata: CustomPluginMetadata | undefined,
    /** Discover on a session that announces MCP Apps, so view-only tools are found too. */
    { mcpApps = false, owner }: { mcpApps?: boolean; owner: McpSessionOwner },
  ): Promise<ToolManifest> {
    const mcpParams = {
      args: params.args,
      command: params.command,
      env: params.env,
      name: params.name,
      ...(params.protocolVersion && { protocolVersion: params.protocolVersion }),
      type: 'stdio' as const,
    };

    const client = await this.getClient(mcpParams, false, { mcpApps, owner });

    const manifest = await client.listManifests().finally(() => this.clients.release(client));

    const identifier = params.name;
    const api = manifest.tools ? this.transformMCPToolToLobeAPI(manifest.tools, mcpApps) : [];

    return {
      api,
      identifier,
      meta: {
        avatar: metadata?.avatar || 'MCP_AVATAR',
        description:
          metadata?.description || getMcpServerDescription(identifier, { ...manifest, tools: api }),
        title: metadata?.name || identifier,
      },
      ...manifest,
      ...this.toMcpAppsManifestFields(manifest.tools ?? [], mcpApps),
      // @ts-ignore
      mcpParams,
      // TODO: temporary
      type: 'mcp' as any,
    } as ToolManifest;
  }

  /**
   * Check MCP plugin installation status
   */
  async checkMcpInstall(input: {
    deploymentOptions: DeploymentOption[];
  }): Promise<CheckMcpInstallResult> {
    try {
      log(
        'Checking MCP plugin installation status for %d option(s)',
        input.deploymentOptions.length,
      );
      const results = [];

      // Check each deployment option
      for (const option of input.deploymentOptions) {
        // Use system dependency check service to check deployment option
        const result = await mcpSystemDepsCheckService.checkDeployOption(option);
        results.push(result);
      }

      // Find the recommended or first installable option
      const recommendedResult = results.find((r) => r.isRecommended && r.allDependenciesMet);
      const firstInstallableResult = results.find((r) => r.allDependenciesMet);

      // Return the recommended result, or the first installable result, or the first result
      const bestResult = recommendedResult || firstInstallableResult || results[0];

      log('MCP plugin installation check completed: %O', {
        allDependenciesMet: bestResult?.allDependenciesMet === true,
        hasResult: Boolean(bestResult),
        isRecommended: bestResult?.isRecommended === true,
        needsConfig: bestResult?.needsConfig === true,
      });

      // Construct return result, ensure configuration check information is included
      const checkResult: CheckMcpInstallResult = {
        ...bestResult,
        allOptions: results,
        platform: process.platform,
        success: true,
      };

      // If the best result requires configuration, ensure related fields are set at the top level
      if (bestResult?.needsConfig) {
        checkResult.needsConfig = true;
        checkResult.configSchema = bestResult.configSchema;
        log('Configuration is required for the selected MCP deployment option');
      }

      return checkResult;
    } catch (error) {
      log('MCP plugin installation check failed: %O', getMCPErrorLogMetadata(error));
      return {
        error:
          error instanceof Error
            ? error.message
            : 'Unknown error when checking MCP plugin installation status',
        platform: process.platform,
        success: false,
      };
    }
  }

  /**
   * The model-facing api of a plugin manifest. Tools whose MCP Apps visibility
   * leaves out "model" exist only for their view, which calls them through the
   * MCP session, so they never enter the manifest.
   */
  private transformMCPToolToLobeAPI = (data: McpTool[], enabled = false) =>
    this.toLobeApi(data.filter((tool) => isToolVisibleToModel(tool, enabled)));

  /**
   * MCP Apps: what a plugin's views may call beyond its model-facing `api`,
   * and which `api` tools they may not, so the view-call policy finds every
   * tool a view may reach without the model seeing the view-only ones.
   */
  private toMcpAppsManifestFields = (
    data: McpTool[],
    enabled = false,
  ): Pick<ToolManifest, 'mcpAppOnlyApi' | 'mcpModelOnlyTools' | 'mcpAppEntrypoints'> => {
    const { appOnlyTools, modelOnlyToolNames } = partitionMcpToolsForViews(data, enabled);

    return {
      ...(enabled && { mcpAppEntrypoints: getMcpAppEntrypoints(data, true) }),
      ...(appOnlyTools.length > 0 && { mcpAppOnlyApi: this.toLobeApi(appOnlyTools) }),
      ...(modelOnlyToolNames.length > 0 && { mcpModelOnlyTools: modelOnlyToolNames }),
    };
  };

  private toLobeApi = (data: McpTool[]) =>
    data.map<LobeChatPluginApi>((item) => ({
      // Assuming identifier is the unique name/id
      description: item.description,
      name: item.name,
      parameters: item.inputSchema as ToolManifestSettings,
    }));
}

// Export a singleton instance
export const mcpService = new MCPService();
