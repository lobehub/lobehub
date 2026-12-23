import { BRANDING_NAME } from '@lobechat/business-const';
import type { McpUiToolMeta } from '@lobechat/const/mcpApp';
import {
  getMcpToolVisibility,
  isMcpToolVisibleTo,
  resolveMcpUiToolMeta,
} from '@lobechat/const/mcpApp';
import {
  McpElicitationClient,
  type McpElicitationContinuation,
  type McpElicitationHost,
  McpInputRequiredError,
  McpProtocolClient,
} from '@lobechat/mcp-elicitation';
import { toRecord } from '@lobechat/utils/object';
import type { Client, Progress, Transport } from '@modelcontextprotocol/client';
import {
  InsufficientScopeError,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import debug from 'debug';

import { collectCatalog, maxCatalogPages } from './catalog';
import { type McpInteraction, McpSuspended } from './continuation';
import { getEventsCapability } from './events/capability';
import { createMcpEventError } from './events/errors';
import { nameHeaderFetch } from './events/nameHeaderFetch';
import type {
  McpEventType,
  McpSubscribeEventParams,
  McpUnsubscribeEventParams,
} from './events/schema';
import {
  MCP_EVENTS_EXTENSION_ID,
  McpListEventsResultSchema,
  McpSubscribeEventParamsSchema,
  McpSubscribeEventResultSchema,
  McpUnsubscribeEventParamsSchema,
  McpUnsubscribeEventResultSchema,
} from './events/schema';
import { legacySse } from './legacySse';
import { getToolUiResourceUri, isToolVisibleToApp, MCP_APPS_CLIENT_CAPABILITIES } from './mcpApp';
import { inspectMcp, type McpInspection } from './protocol';
import { createMCPSSRFBlockedError, isMCPSSRFBlockedError, mcpSsrfSafeFetch } from './ssrf';
import { captureStdioDiagnostics } from './stdioDiagnostics';
import { callWithTasks, mcpTasksExtension } from './tasks';
import { getMcpToolTimeoutMs } from './timeout';
import {
  type MCPClientParams,
  type McpPrompt,
  type McpResource,
  type McpTool,
  type ToolCallResult,
} from './types';
import { createMCPError } from './types';
import { getMCPErrorLogMetadata, getMCPLogOrigin } from './utils';

const log = debug('lobe-mcp:client');
// MCP tool call timeout (milliseconds), configurable via the environment variable MCP_TOOL_TIMEOUT, default is 60000
// Parse MCP_TOOL_TIMEOUT, only use if it's a valid positive number, otherwise fallback to default 60000
const MCP_TOOL_TIMEOUT = getMcpToolTimeoutMs();
// How long a failed tool listing counts as "no views" before the next result lists again
const UI_RESOURCE_LIST_RETRY_MS = 60_000;

/**
 * A request the SSRF policy refused is a configuration error, never a transient
 * or empty result: surface it as the structured `SSRF_BLOCKED` error.
 */
const throwIfSSRFBlocked = (e: unknown) => {
  if (isMCPSSRFBlockedError(e)) throw createMCPSSRFBlockedError(e);
};

export interface MCPClientOptions {
  elicitationEnabled?: boolean;
  /**
   * Advertise MCP Apps (SEP-1865) during `initialize`, so servers expose their
   * interactive views. Off: the client announces itself as it did before MCP
   * Apps, and servers answer as they would any other client.
   */
  mcpApps?: boolean;
  /** Advertise SEP-3415 and enable webhook subscription requests. */
  mcpEvents?: boolean;
  tasksEnabled?: boolean;
}

export class MCPClient {
  private mcp: Client;
  private elicitation: McpElicitationClient;
  private transport: Transport;
  private params: MCPClientParams;
  private mcpEvents: boolean;
  private rawDiscoverCapabilities?: unknown;
  private readonly durableTasks: boolean;
  private readonly elicitationEnabled: boolean;
  /** tool name → `ui://` resource URI, filled from the last successful `listTools` */
  private uiResourceUris?: Map<string, string>;
  private readonly mcpApps: boolean;
  private toolUiMeta?: Map<string, McpUiToolMeta>;
  /**
   * The tools a view may call (`_meta.ui.visibility` with "app", or unset), from
   * the same listing. An allow-list: a name the listing didn't name is refused.
   */
  private appVisibleTools?: Set<string>;
  /** Tools only views may call (`_meta.ui.visibility` without "model"), from the same listing */
  private modelHiddenTools?: Set<string>;
  /** When the last `getToolUiResourceUri` listing failed, while no listing has succeeded */
  private uiResourceListFailedAt?: number;
  private catalogGeneration = 0;

  constructor(
    params: MCPClientParams,
    {
      mcpApps = false,
      mcpEvents = false,
      elicitationEnabled = false,
      tasksEnabled = false,
    }: MCPClientOptions = {},
  ) {
    const sse = params.type === 'http' && params.transport === 'sse';
    if (sse && params.protocolVersion && params.protocolVersion !== 'legacy')
      throw createMCPError('VALIDATION_ERROR', 'SSE requires the legacy MCP protocol.');
    this.durableTasks = tasksEnabled;
    this.elicitationEnabled = elicitationEnabled;
    this.mcpApps = mcpApps;
    this.params = params;
    this.mcpEvents = mcpEvents;
    this.mcp = new McpProtocolClient(
      { name: 'lobehub-mcp-client', version: '1.0.0' },
      {
        ...(mcpApps || mcpEvents || tasksEnabled
          ? {
              capabilities: {
                extensions: {
                  ...(mcpApps ? MCP_APPS_CLIENT_CAPABILITIES.extensions : {}),
                  ...(tasksEnabled ? { [mcpTasksExtension]: {} } : {}),
                  ...(mcpEvents ? { [MCP_EVENTS_EXTENSION_ID]: {} } : {}),
                },
              },
            }
          : {}),
        // Stdio stays legacy: auto would spawn a sibling probe process and can
        // wait the entire probe timeout on servers that ignore unknown requests.
        versionNegotiation: {
          mode: sse
            ? 'legacy'
            : params.protocolVersion === '2026-07-28'
              ? { pin: params.protocolVersion }
              : (params.protocolVersion ?? (params.type === 'http' ? 'auto' : 'legacy')),
        },
        // Elicitation is hosted explicitly; sampling and roots remain disabled.
        inputRequired: { autoFulfill: false },
        listMaxPages: maxCatalogPages,
      },
    );
    // A server whose tools changed (a view's visibility, its `ui://` resource)
    // voids what its last listing taught; the next lookup lists them again
    this.mcp.setNotificationHandler('notifications/tools/list_changed', () =>
      this.forgetToolListing(),
    );

    this.elicitation = new McpElicitationClient(this.mcp, elicitationEnabled);

    switch (params.type) {
      case 'http': {
        log('Using HTTP transport: %O', {
          origin: getMCPLogOrigin(params.url),
          type: params.type,
        });

        // Build headers, including custom headers and authentication information
        const headers: Record<string, string> = { ...params.headers };

        // Handle authentication configuration
        if (params.auth) {
          switch (params.auth.type) {
            case 'bearer': {
              if (params.auth.token) {
                headers['Authorization'] = `Bearer ${params.auth.token}`;
                log('Added Bearer token authentication');
              }
              break;
            }
            case 'oauth2': {
              if (params.auth.accessToken) {
                headers['Authorization'] = `Bearer ${params.auth.accessToken}`;
                log('Added OAuth2 access token authentication');
              }
              break;
            }

            default: {
              // No authentication required
              break;
            }
          }
        }

        // Create StreamableHTTPClientTransport and pass headers. Every request
        // it makes (including redirects and OAuth) goes through the SSRF-safe
        // fetch: this client runs on the server, never on the user's device.
        // MCP Events wraps that same fetch to add the Mcp-Name header, so it never
        // trades the SSRF guard for the header.
        this.transport = sse
          ? legacySse(new URL(params.url), headers)
          : new StreamableHTTPClientTransport(new URL(params.url), {
              fetch: mcpEvents
                ? nameHeaderFetch(mcpSsrfSafeFetch, (capabilities) => {
                    this.rawDiscoverCapabilities = capabilities;
                  })
                : mcpSsrfSafeFetch,
              requestInit: { headers },
            });

        log('HTTP transport created with %d header(s)', Object.keys(headers).length);

        break;
      }

      case 'stdio': {
        log('Using stdio transport');

        this.transport = new StdioClientTransport({
          args: params.args,
          command: params.command,
          env: {
            ...getDefaultEnvironment(),
            ...params.env,
          },
          stderr: 'pipe',
        });
        break;
      }

      default: {
        const err = createMCPError(
          'VALIDATION_ERROR',
          `Unsupported MCP connection type: ${(params as any).type}`,
          {
            params: { type: (params as any).type },
          },
        );
        console.error('Failed to create MCP client:', getMCPErrorLogMetadata(err));
        throw err;
      }
    }
  }

  async initialize(
    options: { onProgress?: (progress: Progress) => void; signal?: AbortSignal } = {},
  ) {
    log('Initializing MCP connection...');
    const diagnostics =
      this.params.type === 'stdio' && this.transport instanceof StdioClientTransport
        ? captureStdioDiagnostics(this.transport, this.params.env)
        : undefined;

    try {
      await this.mcp.connect(this.transport, {
        onprogress: options.onProgress,
        ...(options.signal && { signal: options.signal }),
      });
      log('MCP connection initialized.');
    } catch (e) {
      console.error('MCP connection failed:', getMCPErrorLogMetadata(e));

      if (this.params.type === 'http') {
        throwIfSSRFBlocked(e);

        if (
          (SdkHttpError.isInstance(e) && (e.status === 401 || e.status === 403)) ||
          UnauthorizedError.isInstance(e) ||
          InsufficientScopeError.isInstance(e)
        )
          throw createMCPError(
            'AUTHORIZATION_ERROR',
            'MCP server authorization failed. Reconnect this MCP in your connector settings and try again.',
            { originalError: e.message },
          );

        if (SdkError.isInstance(e) && e.code === SdkErrorCode.RequestTimeout)
          throw createMCPError(
            'INITIALIZATION_TIMEOUT',
            'MCP server version negotiation timed out. Check the server connection and try again.',
          );

        if (SdkError.isInstance(e) && e.code === SdkErrorCode.EraNegotiationFailed)
          throw createMCPError(
            'CONNECTION_FAILED',
            `Could not negotiate the MCP server protocol: ${e.message}`,
          );

        throw e;
      }

      const metadata = {
        errorLog: diagnostics?.read(),
        originalError: (e as Error).message,
        params: { type: this.params.type },
        step: 'mcp_connect',
      };
      if (SdkError.isInstance(e) && e.code === SdkErrorCode.ConnectionClosed) {
        throw createMCPError(
          'CONNECTION_FAILED',
          'Failed to connect to MCP server, please check your configuration',
          metadata,
        );
      }

      throw createMCPError('UNKNOWN_ERROR', (e as Error).message, metadata);
    } finally {
      diagnostics?.release();
    }
  }

  async disconnect() {
    await this.elicitation.closeWhenIdle();
    log('MCP connection disconnected.');
  }

  inspect(query: McpInspection, signal: AbortSignal) {
    return inspectMcp(
      this.mcp,
      this.params,
      {
        apps: this.mcpApps,
        events: this.getEventsCapability().supported,
        elicitation: this.elicitationEnabled,
        tasks: this.durableTasks,
      },
      query,
      signal,
    );
  }

  getProtocolEra() {
    return this.mcp.getProtocolEra();
  }

  getEventsCapability() {
    if (!this.mcpEvents) return { supported: false };
    return getEventsCapability(
      this.rawDiscoverCapabilities ?? this.mcp.getServerCapabilities(),
      this.getProtocolEra(),
    );
  }

  private assertEventsCapability() {
    if (!this.getEventsCapability().supported) {
      throw createMCPError(
        'VALIDATION_ERROR',
        'MCP Events Unsupported: this connection does not support events',
      );
    }
  }

  async listEvents(): Promise<McpEventType[]> {
    this.assertEventsCapability();
    const events: McpEventType[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    try {
      do {
        const page = await this.mcp.request(
          { method: 'events/list', params: cursor ? { cursor } : {} },
          McpListEventsResultSchema,
          { timeout: MCP_TOOL_TIMEOUT },
        );
        events.push(...page.events);
        cursor = page.nextCursor;
        if (cursor) {
          if (cursors.has(cursor))
            throw createMCPError(
              'VALIDATION_ERROR',
              'MCP events/list returned a repeated pagination cursor',
            );
          cursors.add(cursor);
        }
      } while (cursor);
      return events;
    } catch (error) {
      if (this.isNoValidSessionError(error)) throw new Error('NoValidSessionId', { cause: error });
      throw createMcpEventError(error);
    }
  }

  async subscribeEvent(input: McpSubscribeEventParams) {
    this.assertEventsCapability();
    try {
      return await this.mcp.request(
        { method: 'events/subscribe', params: McpSubscribeEventParamsSchema.parse(input) },
        McpSubscribeEventResultSchema,
        { timeout: MCP_TOOL_TIMEOUT },
      );
    } catch (error) {
      if (this.isNoValidSessionError(error)) throw new Error('NoValidSessionId', { cause: error });
      throw createMcpEventError(error);
    }
  }

  async unsubscribeEvent(input: McpUnsubscribeEventParams) {
    this.assertEventsCapability();
    try {
      return await this.mcp.request(
        { method: 'events/unsubscribe', params: McpUnsubscribeEventParamsSchema.parse(input) },
        McpUnsubscribeEventResultSchema,
        { timeout: MCP_TOOL_TIMEOUT },
      );
    } catch (error) {
      if (this.isNoValidSessionError(error)) throw new Error('NoValidSessionId', { cause: error });
      throw createMcpEventError(error);
    }
  }

  /**
   * Detect the StreamableHTTP "session expired" error.
   *
   * Happens when the remote MCP server restarts: the cached client still sends
   * the old session id and the server rejects it with HTTP 404. The legacy
   * example-server message is also recognized. Callers (e.g. MCPService) surface this as a dedicated
   * `NoValidSessionId` error and retry with a freshly-initialized session.
   */
  private isNoValidSessionError(e: unknown): boolean {
    return (
      this.getProtocolEra() !== 'modern' &&
      ((SdkHttpError.isInstance(e) && e.status === 404) ||
        (e instanceof Error && e.message.includes('No valid session ID provided')))
    );
  }

  /**
   * `pinned` serves a caller that validates a call against this exact listing:
   * it is bounded and refused when the server changes its tools meanwhile.
   * Syncs and manifest reads keep whatever the server answered.
   */
  async listTools({ pinned = false, refreshCatalog = false } = {}) {
    try {
      log('Listing tools...');
      const listPage = (cursor?: string) =>
        cursor
          ? this.mcp.listTools({ cursor })
          : refreshCatalog
            ? this.mcp.listTools(undefined, { cacheMode: 'refresh' })
            : this.mcp.listTools();
      const generation = this.catalogGeneration;
      const tools = pinned
        ? await collectCatalog(async (cursor) => {
            const page = await listPage(cursor);
            return { items: page.tools, nextCursor: page.nextCursor };
          })
        : (await listPage()).tools;
      if (pinned && this.catalogGeneration !== generation)
        throw new Error('MCP catalog changed during discovery');
      this.toolUiMeta = this.mcpApps
        ? new Map(tools.map((tool) => [tool.name, resolveMcpUiToolMeta(tool._meta)]))
        : undefined;
      this.uiResourceUris = new Map(
        tools.flatMap((tool) => {
          const uri = getToolUiResourceUri(tool, this.mcpApps);
          return uri ? [[tool.name, uri] as const] : [];
        }),
      );
      this.appVisibleTools = new Set(
        tools.filter((tool) => isToolVisibleToApp(tool, this.mcpApps)).map((tool) => tool.name),
      );
      this.modelHiddenTools = new Set(
        tools
          .filter(
            (tool) => !isMcpToolVisibleTo(getMcpToolVisibility(tool._meta, this.mcpApps), 'model'),
          )
          .map((tool) => tool.name),
      );
      log('Listed %d MCP tool(s)', tools.length);
      return (
        this.mcpApps
          ? tools.map((tool) => ({
              ...tool,
              icons: tool.icons ?? this.mcp.getServerVersion()?.icons,
            }))
          : tools
      ) as McpTool[];
    } catch (e) {
      console.error('Failed to list MCP tools:', getMCPErrorLogMetadata(e));
      throwIfSSRFBlocked(e);

      if (this.isNoValidSessionError(e)) {
        throw new Error('NoValidSessionId', { cause: e });
      }

      if (!refreshCatalog && ProtocolError.isInstance(e) && e.code === -32601) return [];
      throw e;
    }
  }

  async listResources() {
    try {
      log('Listing resources...');
      const resources = await collectCatalog(async (cursor) => {
        const page = cursor
          ? await this.mcp.listResources({ cursor })
          : await this.mcp.listResources();
        return { items: page.resources, nextCursor: page.nextCursor };
      });
      log('Listed %d MCP resource(s)', resources.length);
      return resources as McpResource[];
    } catch (e) {
      console.error('Failed to list MCP resources:', getMCPErrorLogMetadata(e));
      throwIfSSRFBlocked(e);

      if (this.isNoValidSessionError(e)) {
        throw new Error('NoValidSessionId', { cause: e });
      }

      if (ProtocolError.isInstance(e) && e.code === -32601) return [];
      throw e;
    }
  }

  async listPrompts() {
    try {
      log('Listing prompts...');
      const prompts = await collectCatalog(async (cursor) => {
        const page = cursor ? await this.mcp.listPrompts({ cursor }) : await this.mcp.listPrompts();
        return { items: page.prompts, nextCursor: page.nextCursor };
      });
      log('Listed %d MCP prompt(s)', prompts.length);
      return prompts as McpPrompt[];
    } catch (e) {
      console.error('Failed to list MCP prompts:', getMCPErrorLogMetadata(e));
      throwIfSSRFBlocked(e);

      if (this.isNoValidSessionError(e)) {
        throw new Error('NoValidSessionId', { cause: e });
      }

      if (ProtocolError.isInstance(e) && e.code === -32601) return [];
      throw e;
    }
  }

  async listManifests() {
    log('Reading MCP server capabilities');

    const [tools, prompts, resources] = await Promise.all([
      this.listTools(),
      this.listPrompts(),
      this.listResources(),
    ]);

    const manifest = {
      prompts: prompts.length === 0 ? undefined : prompts,
      resources: resources.length === 0 ? undefined : resources,
      title: this.mcp.getServerVersion()?.title,
      tools: tools.length === 0 ? undefined : tools,
      version: this.mcp.getServerVersion()?.version?.replace('v', ''),
    };

    log('Listed MCP manifest: %O', {
      promptCount: prompts.length,
      resourceCount: resources.length,
      toolCount: tools.length,
    });

    return manifest;
  }

  /**
   * The MCP Apps `ui://` resource a tool renders its result with, if any.
   * Lists tools once per client to learn it. A failed listing counts as "no
   * views" for `UI_RESOURCE_LIST_RETRY_MS` instead of being retried on every
   * call, then the next call lists again. On the server nothing else refreshes
   * the map: manifests are listed on a separate client without MCP Apps.
   */
  async getToolUiMeta(toolName: string) {
    if (!this.mcpApps) return undefined;
    await this.ensureToolUiListed();
    return this.toolUiMeta?.get(toolName);
  }

  async getToolUiResourceUri(toolName: string): Promise<string | undefined> {
    await this.ensureToolUiListed();

    return this.uiResourceUris?.get(toolName);
  }

  /**
   * Whether a view may call `toolName`: the listing named it, with a
   * `_meta.ui.visibility` that includes "app" or is unset. Unknown while the
   * tools can't be listed, which counts as no: a view's call is refused rather
   * than run unchecked.
   */
  async isToolCallableByApp(toolName: string): Promise<boolean> {
    await this.ensureToolUiListed();
    return !!this.appVisibleTools?.has(toolName);
  }

  /**
   * Whether the server keeps `toolName` from the model (`_meta.ui.visibility`
   * without "model"): only its views may call it. Unknown while the tools
   * can't be listed, which counts as no, so the model's calls keep running.
   */
  async isToolHiddenFromModel(toolName: string): Promise<boolean> {
    await this.ensureToolUiListed();

    return !!this.modelHiddenTools?.has(toolName);
  }

  private forgetToolListing() {
    this.catalogGeneration++;
    this.uiResourceUris = undefined;
    this.toolUiMeta = undefined;
    this.appVisibleTools = undefined;
    this.modelHiddenTools = undefined;
    this.uiResourceListFailedAt = undefined;
  }

  /** List tools once per client for their MCP Apps metadata; see {@link getToolUiResourceUri}. */
  private async ensureToolUiListed() {
    const failedAt = this.uiResourceListFailedAt;
    if (
      !this.uiResourceUris &&
      (failedAt === undefined || Date.now() - failedAt >= UI_RESOURCE_LIST_RETRY_MS)
    ) {
      try {
        await this.listTools();
      } catch (error) {
        // View discovery is optional; protocol continuations and expired sessions
        // must still reach the caller instead of becoming a cached empty listing.
        if (
          error instanceof McpInputRequiredError ||
          (error as Error).message === 'NoValidSessionId' ||
          (SdkError.isInstance(error) && error.code === SdkErrorCode.UnsupportedResultType)
        )
          throw error;
        console.error('MCP App tool discovery failed:', getMCPErrorLogMetadata(error));
      }
      this.uiResourceListFailedAt = this.uiResourceUris ? undefined : Date.now();
    }
  }

  async readResource(uri: string) {
    log('Reading resource: %s', uri);
    try {
      return await this.mcp.readResource({ uri });
    } catch (e) {
      throwIfSSRFBlocked(e);
      if (this.isNoValidSessionError(e)) {
        throw new Error('NoValidSessionId', { cause: e });
      }
      throw e;
    }
  }

  async callTool(
    toolName: string,
    args: any,
    options: {
      binding?: string;
      interaction?: McpInteraction;
      host?: McpElicitationHost;
      continuation?: McpElicitationContinuation;
      signal?: AbortSignal;
      onProgress?: (progress: Progress) => void;
      interactive?: boolean;
      timeoutMs?: number;
    } = {},
  ): Promise<ToolCallResult> {
    log('Calling MCP tool: %O', { timeout: MCP_TOOL_TIMEOUT, toolName });
    const { interaction, binding, signal } = options;
    if (interaction && binding && signal) {
      const { resume } = interaction;
      if (resume && resume.binding !== binding) throw new Error('MCP session binding changed');
      if (
        this.mcp.getProtocolEra() === 'modern' &&
        this.mcp.getServerCapabilities()?.extensions?.[mcpTasksExtension]
      )
        return callWithTasks(
          this.mcp,
          this.transport,
          binding,
          { interaction, signal, onProgress: options.onProgress },
          toolName,
          args,
        );
      if (resume?.remote || resume?.cancel) throw new Error('MCP task capability unavailable');
      if (
        resume?.continuation?.legacyUrl &&
        Object.values(resume.continuation.inputResponses).some(
          (answer) => !('action' in answer) || answer.action !== 'accept',
        )
      )
        return { content: [], isError: true };
      options = {
        ...options,
        continuation: resume?.continuation,
        host: {
          request: (params, context) => interaction.requestLegacy(binding, params, context.signal),
        },
      };
    }
    try {
      const invoke =
        options.interactive && options.host
          ? () =>
              this.elicitation.callToolInteractively(
                { arguments: args, name: toolName },
                { timeout: options.timeoutMs ?? MCP_TOOL_TIMEOUT, signal: options.signal },
                options.host!,
              )
          : () =>
              this.elicitation.callTool(
                { arguments: args, name: toolName },
                {
                  timeout: options.timeoutMs ?? MCP_TOOL_TIMEOUT,
                  signal: options.signal,
                  ...(options.onProgress && { onprogress: options.onProgress }),
                },
                options.host,
                options.continuation,
              );
      const result = await invoke();
      log('MCP tool call completed: %O', {
        contentBlockCount: Array.isArray(result.content) ? result.content.length : 0,
        isError: result.isError === true,
        toolName,
      });
      return result as ToolCallResult;
    } catch (e) {
      throwIfSSRFBlocked(e);
      // The server rejects the request before executing the tool, so retrying
      // with a fresh session is safe (no double side effects).
      if (this.isNoValidSessionError(e)) {
        throw new Error('NoValidSessionId', { cause: e });
      }
      if (interaction && binding && e instanceof McpInputRequiredError) {
        await interaction.suspend({ binding, checkpoint: e.checkpoint });
        throw new McpSuspended();
      }
      if (
        !options.host &&
        (e instanceof McpInputRequiredError ||
          (SdkError.isInstance(e) &&
            e.code === SdkErrorCode.UnsupportedResultType &&
            toRecord(e.data)?.resultType === 'input_required'))
      ) {
        return {
          content: [
            {
              type: 'text',
              text: `This MCP tool requires user input that ${BRANDING_NAME} does not support yet. Use a tool that does not require additional input.`,
            },
          ],
          isError: true,
        };
      }
      throw e;
    }
  }
}
