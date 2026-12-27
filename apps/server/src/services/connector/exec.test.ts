import { getMcpServerFingerprint } from '@lobechat/const/mcpApp';
import { UnauthorizedError } from '@modelcontextprotocol/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectorToolPermission } from '@/database/schemas';
import { deviceGateway } from '@/server/services/deviceGateway';
import { mcpService } from '@/server/services/mcp';
import type * as ContentProcessorModule from '@/server/services/mcp/contentProcessor';

import { callConnectorToolById, readConnectorUiResourceById } from './exec';
import { connectorSyncContextForRow, scheduleStaleConnectorToolsRefresh } from './refresh';
import { ensureFreshConnectorToken } from './tokens';

vi.mock('@/server/services/mcp', () => ({
  mcpService: { callTool: vi.fn(), readUiResource: vi.fn() },
}));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: { isConfigured: false } }));
const callCloudMcpEndpoint = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/discover', () => ({
  DiscoverService: vi.fn(function DiscoverService() {
    return { callCloudMcpEndpoint };
  }),
}));
const processContentBlocks = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/mcp/contentProcessor', async (importOriginal) => ({
  ...(await importOriginal<typeof ContentProcessorModule>()),
  processContentBlocks,
}));
const mcpAppsEnabled = vi.hoisted(() => vi.fn().mockResolvedValue(false));
vi.mock('@/server/services/mcp/featureGate', () => ({ isMcpAppsEnabled: mcpAppsEnabled }));
vi.mock('./tokens', () => ({
  ensureFreshConnectorToken: vi.fn(async (c) => c),
  ensureFreshLinkToken: vi.fn(async (_connector, link) => link),
}));
// The background tool-list refresh is exercised in refresh.test.ts. Here we only
// verify the call site wires it up and stays isolated from it.
vi.mock('./refresh', () => ({
  buildLastSyncedAtMap: vi.fn(() => new Map()),
  // The run's own context unless a test hands a personal row its own scope
  connectorSyncContextForRow: vi.fn((ctx: unknown) => ctx),
  scheduleStaleConnectorToolsRefresh: vi.fn(),
}));

const connector = {
  credentials: { accessToken: 'tok', type: 'oauth2' },
  id: 'c1',
  identifier: 'my-conn',
  isEnabled: true,
  mcpConnectionType: 'http',
  mcpServerUrl: 'https://mcp.example.com',
  mcpStdioConfig: null,
  name: 'My Connector',
  oidcConfig: null,
} as any;

const tool = (over: Record<string, unknown> = {}) => ({
  permission: ConnectorToolPermission.auto,
  toolName: 'do_thing',
  ...over,
});

const makeCtx = (connectors: any[], tools: any[], { agentVisible = true } = {}) =>
  ({
    agentModel: { existsById: vi.fn().mockResolvedValue(agentVisible) },
    connectorModel: {
      getLinkModel: () => ({ listByConnectorIds: async () => [] }),
      queryByIdentifiers: vi.fn().mockResolvedValue(connectors),
      resolveByIdentifiers: vi.fn().mockResolvedValue(connectors),
      // Every row its own tool set, keyed by its tool prefix
      resolveToolSets: vi.fn(async () =>
        connectors.map((row) => ({ ...row, toolIdentifier: row.toolIdentifier ?? row.identifier })),
      ),
    },
    connectorToolModel: { queryByConnector: vi.fn().mockResolvedValue(tools) },
  }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  mcpAppsEnabled.mockResolvedValue(false);
  vi.mocked(ensureFreshConnectorToken).mockImplementation(async (c: any) => c);
  (deviceGateway as any).isConfigured = false;
});

describe('callConnectorToolById', () => {
  it('rejects when the connector is not found', async () => {
    await expect(
      callConnectorToolById({ identifier: 'x', toolName: 'do_thing' }, makeCtx([], [])),
    ).rejects.toHaveProperty('code', 'NOT_FOUND');
  });

  it('rejects when the connector is disabled', async () => {
    const ctx = makeCtx([{ ...connector, isEnabled: false }], [tool()]);
    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx),
    ).rejects.toHaveProperty('code', 'FORBIDDEN');
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  describe('an unfinished marketplace install', () => {
    // A reinstall over a plugin row rewrites the endpoint and resets the row to
    // disconnected until its tools sync: the old tool rows must not run on it
    const pending = {
      ...connector,
      metadata: {},
      sourceType: 'marketplace',
      status: 'disconnected',
    };
    const call = (row: any, pluginRow?: unknown) =>
      callConnectorToolById(
        { identifier: 'my-conn', toolName: 'do_thing' },
        {
          ...makeCtx([row], [tool()]),
          pluginModel: { findById: vi.fn().mockResolvedValue(pluginRow) },
        },
      );

    it('refuses a pending reinstall over a plugin row', async () => {
      await expect(call(pending, { identifier: 'my-conn' })).rejects.toHaveProperty(
        'code',
        'FORBIDDEN',
      );
      expect(mcpService.callTool).not.toHaveBeenCalled();
    });

    it('refuses a connected row with neither its install mark nor a plugin row', async () => {
      await expect(call({ ...pending, status: 'connected' })).rejects.toHaveProperty(
        'code',
        'FORBIDDEN',
      );
      expect(mcpService.callTool).not.toHaveBeenCalled();
    });

    it('runs a connected row once a plugin row or its install mark finishes it', async () => {
      vi.mocked(mcpService.callTool).mockResolvedValue({ ok: true } as any);

      await call({ ...pending, status: 'connected' }, { identifier: 'my-conn' });
      await call({ ...pending, metadata: { marketplaceInstalled: true }, status: 'connected' });

      expect(mcpService.callTool).toHaveBeenCalledTimes(2);
    });
  });

  it('rejects an unknown tool name not in the synced list', async () => {
    const ctx = makeCtx([connector], [tool({ toolName: 'other' })]);
    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx),
    ).rejects.toHaveProperty('code', 'BAD_REQUEST');
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  it('rejects a disabled tool', async () => {
    const ctx = makeCtx([connector], [tool({ permission: ConnectorToolPermission.disabled })]);
    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx),
    ).rejects.toHaveProperty('code', 'FORBIDDEN');
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  it('refuses an unattended call to a tool that needs approval, and still runs it attended', async () => {
    const ctx = makeCtx(
      [connector],
      [tool({ permission: ConnectorToolPermission.needs_approval })],
    );
    vi.mocked(mcpService.callTool).mockResolvedValue({ content: 'ok' } as any);

    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing', unattended: true }, ctx),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', reason: 'approval_required' });
    expect(mcpService.callTool).not.toHaveBeenCalled();

    // The chat path keeps its own approval step: the call reaches the server.
    await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);
    expect(mcpService.callTool).toHaveBeenCalledTimes(1);
  });

  it('refuses an unattended call to a tool marked for mandatory approval even when set to auto', async () => {
    const ctx = makeCtx([connector], [tool({ metadata: { mandatoryApproval: true } })]);

    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing', unattended: true }, ctx),
    ).rejects.toMatchObject({ reason: 'approval_required' });
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  it('refuses a model call to a tool only its view may call, and runs the view call', async () => {
    const ctx = makeCtx([connector], [tool({ metadata: { visibility: ['app'] } })]);
    vi.mocked(mcpService.callTool).mockResolvedValue({ content: 'ok' } as any);

    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx),
    ).rejects.toHaveProperty('code', 'FORBIDDEN');
    expect(mcpService.callTool).not.toHaveBeenCalled();

    const server = await getMcpServerFingerprint({ type: 'http', url: connector.mcpServerUrl! });
    await callConnectorToolById(
      { fromApp: true, identifier: 'my-conn', server, toolName: 'do_thing' },
      ctx,
    );
    expect(mcpService.callTool).toHaveBeenCalledWith(expect.objectContaining({ fromApp: true }));
  });

  it('calls the remote MCP with the connector auth for an allowed tool', async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const ctx = makeCtx([connector], [tool()]);

    const res = await callConnectorToolById(
      { args: '{"a":1}', identifier: 'my-conn', toolName: 'do_thing' },
      ctx,
    );

    expect(res).toEqual({ success: true });
    expect(mcpService.callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        argsStr: '{"a":1}',
        clientParams: expect.objectContaining({
          auth: expect.objectContaining({ accessToken: 'tok', type: 'oauth2' }),
          type: 'http',
          url: 'https://mcp.example.com',
        }),
        toolName: 'do_thing',
      }),
    );
  });

  // Image / audio blocks become the caller's files, as `tools.mcp.callTool` stores them
  it("stores a result's media blocks with the caller's file service", async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const fileService = { uploadMedia: vi.fn() };
    const blocks = [{ data: 'aGk=', mimeType: 'image/png', type: 'image' }];
    processContentBlocks.mockResolvedValue([{ text: 'stored', type: 'text' }]);

    await callConnectorToolById(
      { identifier: 'my-conn', toolName: 'do_thing' },
      { ...makeCtx([connector], [tool()]), resolveFileService: () => fileService },
    );

    const { processContentBlocks: processor } = vi.mocked(mcpService.callTool).mock.calls[0][0];
    expect(processor).toBeTypeOf('function');
    await expect(processor!(blocks as any)).resolves.toEqual([{ text: 'stored', type: 'text' }]);
    expect(processContentBlocks).toHaveBeenCalledWith(blocks, fileService);
  });

  it('formats media blocks as returned without file storage, or for a view', async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const resolveFileService = vi.fn(() => ({ uploadMedia: vi.fn() }) as any);

    await callConnectorToolById(
      { identifier: 'my-conn', toolName: 'do_thing' },
      { ...makeCtx([connector], [tool()]), resolveFileService: () => undefined },
    );
    const server = await getMcpServerFingerprint({ type: 'http', url: connector.mcpServerUrl! });
    await callConnectorToolById(
      { fromApp: true, identifier: 'my-conn', server, toolName: 'do_thing' },
      { ...makeCtx([connector], [tool()]), resolveFileService },
    );

    expect(mcpService.callTool).toHaveBeenCalledTimes(2);
    for (const [call] of vi.mocked(mcpService.callTool).mock.calls) {
      expect(call.processContentBlocks).toBeUndefined();
    }
    expect(resolveFileService).not.toHaveBeenCalled();
  });

  // Built only for an HTTP call: storage that cannot be built must not fail another kind
  it('never reads file storage for a call that does not reach an HTTP server', async () => {
    const resolveFileService = vi.fn();
    const ctx = { ...makeCtx([connector], [tool()]), resolveFileService };

    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'missing' }, ctx),
    ).rejects.toHaveProperty('code', 'BAD_REQUEST');
    expect(resolveFileService).not.toHaveBeenCalled();
  });

  it.each([true, false])('passes the caller mcp_apps flag (%s) through', async (enabled) => {
    mcpAppsEnabled.mockResolvedValueOnce(enabled);
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const ctx = { ...makeCtx([connector], [tool()]), userId: 'user-1' };

    await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);

    expect(mcpAppsEnabled).toHaveBeenCalledWith('user-1');
    expect(mcpService.callTool).toHaveBeenCalledWith(expect.objectContaining({ mcpApps: enabled }));
  });

  it("runs the call on the caller's own MCP session, in the connector's workspace", async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const shared = { ...connector, userId: 'creator', workspaceId: 'ws-1' };

    for (const userId of ['member-a', 'member-b']) {
      await callConnectorToolById(
        { identifier: 'my-conn', toolName: 'do_thing' },
        { ...makeCtx([shared], [tool()]), userId },
      );
    }

    expect(vi.mocked(mcpService.callTool).mock.calls.map(([call]) => call.owner)).toEqual([
      { userId: 'member-a', workspaceId: 'ws-1' },
      { userId: 'member-b', workspaceId: 'ws-1' },
    ]);
  });

  it.each([true, undefined])(
    'passes whether a view made the call (%s) through',
    async (fromApp) => {
      vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
      const ctx = makeCtx([connector], [tool()]);

      const server = await getMcpServerFingerprint({ type: 'http', url: connector.mcpServerUrl! });
      await callConnectorToolById(
        { fromApp, identifier: 'my-conn', server, toolName: 'do_thing' },
        ctx,
      );

      expect(mcpService.callTool).toHaveBeenCalledWith(expect.objectContaining({ fromApp }));
    },
  );

  it("refuses a view's call once only the connector's routing headers changed", async () => {
    const server = await getMcpServerFingerprint({ type: 'http', url: connector.mcpServerUrl! });
    const retargeted = { ...connector, metadata: { customHeaders: { 'X-Tenant': 'b' } } };

    await expect(
      callConnectorToolById(
        { fromApp: true, identifier: 'my-conn', server, toolName: 'do_thing' },
        makeCtx([retargeted], [tool()]),
      ),
    ).rejects.toHaveProperty('code', 'FORBIDDEN');
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  it("refuses a view's call once the connector reaches another server than the view's", async () => {
    const ctx = makeCtx([connector], [tool()]);
    const other = await getMcpServerFingerprint({ type: 'http', url: 'https://old.example.com' });

    for (const server of [other, undefined]) {
      await expect(
        callConnectorToolById(
          { fromApp: true, identifier: 'my-conn', server, toolName: 'do_thing' },
          ctx,
        ),
      ).rejects.toHaveProperty('code', 'FORBIDDEN');
    }
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  it('uses the refreshed token when the connector token was refreshed', async () => {
    vi.mocked(ensureFreshConnectorToken).mockResolvedValueOnce({
      ...connector,
      credentials: { accessToken: 'refreshed', type: 'oauth2' },
    } as any);
    vi.mocked(mcpService.callTool).mockResolvedValue({ ok: true });
    const ctx = makeCtx([connector], [tool()]);

    await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);

    expect(mcpService.callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        clientParams: expect.objectContaining({
          auth: expect.objectContaining({ accessToken: 'refreshed' }),
        }),
      }),
    );
  });

  it.each([90_000, 180_000])(
    'keeps interactive MCP timeout aligned with the bounded elicitation deadline (%i ms)',
    async (budget) => {
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      try {
        const createLegacyHost = vi.fn(() => ({ request: vi.fn() }));
        const ctx = {
          ...makeCtx([connector], [tool()]),
          mcpElicitationService: {
            assertIdentity: vi.fn(),
            createLegacyHost,
            userId: 'owner',
          },
        };
        await callConnectorToolById(
          {
            identifier: 'my-conn',
            toolName: 'do_thing',
            elicitation: {
              deadline: now + budget,
              identity: {
                apiName: 'do_thing',
                assistantMessageId: 'assistant',
                identifier: 'my-conn',
                operationId: 'operation',
                toolCallId: 'call_1',
              },
            },
          },
          ctx,
        );
        const bounded = Math.min(budget, 120_000);
        expect(createLegacyHost).toHaveBeenCalledWith(expect.anything(), now + bounded);
        expect(mcpService.callTool).toHaveBeenCalledWith(
          expect.objectContaining({
            elicitation: expect.objectContaining({ interactive: true, timeoutMs: bounded }),
          }),
        );
      } finally {
        clock.mockRestore();
      }
    },
  );
  it('asks the owner to reconnect a terminal OAuth account before sending a tool call', async () => {
    vi.mocked(ensureFreshConnectorToken).mockResolvedValueOnce({
      ...connector,
      credentials: {
        accessToken: 'expired',
        refreshState: { status: 'reconnect_required' },
        type: 'oauth2',
      },
    });

    const result = await callConnectorToolById(
      { identifier: 'my-conn', toolName: 'do_thing' },
      makeCtx([connector], [tool()]),
    );

    expect(result).toMatchObject({
      content: expect.stringContaining("reconnect 'my-conn'"),
      error: { type: 'AUTHORIZATION_ERROR' },
      success: false,
    });
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  // Only a view relayed to a device skips it (exec.deviceView.test.ts)
  it("keeps the background tool-list refresh for an HTTP connector's view calls", async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const server = await getMcpServerFingerprint({ type: 'http', url: connector.mcpServerUrl! });

    await callConnectorToolById(
      { fromApp: true, identifier: 'my-conn', server, toolName: 'do_thing' },
      makeCtx([connector], [tool()]),
    );

    expect(scheduleStaleConnectorToolsRefresh).toHaveBeenCalled();
  });

  it('schedules a background tool-list refresh for the connector', async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const ctx = makeCtx([connector], [tool()]);

    await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);

    expect(scheduleStaleConnectorToolsRefresh).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          id: 'c1',
          mcpConnectionType: 'http',
          mcpServerUrl: 'https://mcp.example.com',
        }),
      ],
      expect.anything(),
      ctx,
    );
  });

  // Stdio is always device-only. Private HTTP is device-only when a gateway
  // is configured; self-hosted servers without one can still access their LAN.
  describe('device-only endpoints', () => {
    it.each([false, true])(
      'rejects a stdio connector with gateway configured: %s',
      async (configured) => {
        (deviceGateway as any).isConfigured = configured;
        const stdioConnector = {
          ...connector,
          mcpConnectionType: 'stdio',
          mcpServerUrl: null,
          mcpStdioConfig: { args: [], command: 'npx' },
        };
        const ctx = makeCtx([stdioConnector], [tool()]);

        const call = callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);
        await expect(call).rejects.toHaveProperty('code', 'BAD_REQUEST');
        // Either device client runs it: the desktop app or `lh connect`.
        await expect(call).rejects.toThrow('the desktop app or `lh connect`');
        expect(mcpService.callTool).not.toHaveBeenCalled();
      },
    );

    it('rejects a local/private-network HTTP connector when the device gateway is configured', async () => {
      (deviceGateway as any).isConfigured = true;
      const localConnector = { ...connector, mcpServerUrl: 'http://192.168.1.10:8080/mcp' };
      const ctx = makeCtx([localConnector], [tool()]);

      await expect(
        callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx),
      ).rejects.toHaveProperty('code', 'BAD_REQUEST');
      expect(mcpService.callTool).not.toHaveBeenCalled();
    });

    it('still calls a local endpoint when no device gateway is configured (self-host)', async () => {
      vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
      const localConnector = { ...connector, mcpServerUrl: 'http://192.168.1.10:8080/mcp' };
      const ctx = makeCtx([localConnector], [tool()]);

      const res = await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);

      expect(res).toEqual({ success: true });
      expect(mcpService.callTool).toHaveBeenCalledTimes(1);
    });

    it('keeps calling public endpoints when the device gateway is configured', async () => {
      (deviceGateway as any).isConfigured = true;
      vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
      const ctx = makeCtx([connector], [tool()]);

      const res = await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);

      expect(res).toEqual({ success: true });
    });
  });

  describe('cloud connectors', () => {
    const cloud = {
      ...connector,
      credentials: null,
      mcpConnectionType: 'cloud',
      mcpServerUrl: null,
    };
    const fileService = { name: 'fileService' };
    const cloudCtx = (caller: unknown) => ({
      ...makeCtx([cloud], [tool()]),
      resolveCloudMcpCaller: vi.fn().mockResolvedValue(caller),
      userId: 'user-1',
    });

    it('runs the tool through the market cloud gateway with the Market token', async () => {
      callCloudMcpEndpoint.mockResolvedValue({ content: [{ text: 'found', type: 'text' }] });
      processContentBlocks.mockImplementation(async (blocks) => blocks);
      const ctx = cloudCtx({
        discoverService: { callCloudMcpEndpoint },
        fileService,
        userAccessToken: 'market-token',
      });

      const res = await callConnectorToolById(
        { args: '{"q":"x"}', identifier: 'my-conn', toolName: 'do_thing' },
        ctx,
      );

      expect(callCloudMcpEndpoint).toHaveBeenCalledWith({
        apiParams: { q: 'x' },
        identifier: 'my-conn',
        toolName: 'do_thing',
        userAccessToken: 'market-token',
      });
      expect(res).toMatchObject({ content: 'found', success: true });
      expect(mcpService.callTool).not.toHaveBeenCalled();
      expect(ensureFreshConnectorToken).not.toHaveBeenCalled();
    });

    it('stores media blocks before formatting the result', async () => {
      const image = { data: 'iVBORw0KGgo', mimeType: 'image/png', type: 'image' };
      const stored = {
        data: 'https://files.example.com/a.png',
        mimeType: 'image/png',
        type: 'image',
      };
      callCloudMcpEndpoint.mockResolvedValue({ content: [image] });
      processContentBlocks.mockResolvedValue([stored]);
      const ctx = cloudCtx({ discoverService: { callCloudMcpEndpoint }, fileService });

      const res = (await callConnectorToolById(
        { identifier: 'my-conn', toolName: 'do_thing' },
        ctx,
      )) as { content: string; state: { content: unknown[] } };

      expect(processContentBlocks).toHaveBeenCalledWith([image], fileService);
      expect(res.content).toBe('![](https://files.example.com/a.png)');
      expect(res.content).not.toContain('iVBOR');
      expect(res.state.content).toEqual([stored]);
    });

    it('refuses the call when there is no Market credential to run it as', async () => {
      const ctx = cloudCtx(undefined);

      await expect(
        callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(callCloudMcpEndpoint).not.toHaveBeenCalled();
    });
  });

  it("refreshes a personal row a workspace run resolved through the row's own scope", async () => {
    // A private agent's workspace run resolves its owner's personal connector;
    // the run's workspace-scoped models cannot write its tool rows.
    const personalContext = { connectorModel: {}, connectorToolModel: {} } as any;
    vi.mocked(connectorSyncContextForRow).mockReturnValueOnce(personalContext);
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const ctx = { ...makeCtx([connector], [tool()]), serverDB: {} as any, userId: 'user-1' };

    await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);

    expect(connectorSyncContextForRow).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ id: 'c1' }),
      ctx.serverDB,
    );
    expect(scheduleStaleConnectorToolsRefresh).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'c1' })],
      expect.anything(),
      { ...personalContext, userId: 'user-1' },
    );
  });

  it('still returns the tool result when the background refresh scheduler throws', async () => {
    // The refresh is a pure optimization; a failure in it must never break the
    // tool call the user actually asked for.
    vi.mocked(scheduleStaleConnectorToolsRefresh).mockImplementationOnce(() => {
      throw new Error('scheduler exploded');
    });
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true });
    const ctx = makeCtx([connector], [tool()]);

    const res = await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);

    expect(res).toEqual({ success: true });
    expect(mcpService.callTool).toHaveBeenCalledTimes(1);
  });
});

describe('readConnectorUiResourceById', () => {
  // The server the connector reaches, which the results in these cases came from
  let SERVER: string;

  beforeEach(async () => {
    mcpAppsEnabled.mockResolvedValue(true);
    SERVER = await getMcpServerFingerprint({ type: 'http', url: connector.mcpServerUrl! });
  });

  it('refuses a view whose result came from another server than the connector reaches', async () => {
    const other = await getMcpServerFingerprint({ type: 'http', url: 'https://old.example.com' });

    await expect(
      readConnectorUiResourceById(
        { identifier: 'my-conn', server: other, uri: 'ui://app' },
        makeCtx([connector], []),
      ),
    ).rejects.toHaveProperty('code', 'NOT_FOUND');
    expect(ensureFreshConnectorToken).not.toHaveBeenCalled();
    expect(mcpService.readUiResource).not.toHaveBeenCalled();
  });

  it('refuses to read a view while the mcp_apps flag is off', async () => {
    mcpAppsEnabled.mockResolvedValue(false);
    const ctx = { ...makeCtx([connector], []), userId: 'user-1' };

    await expect(
      readConnectorUiResourceById({ identifier: 'my-conn', server: SERVER, uri: 'ui://app' }, ctx),
    ).rejects.toHaveProperty('code', 'FORBIDDEN');

    expect(mcpAppsEnabled).toHaveBeenCalledWith('user-1');
    expect(ensureFreshConnectorToken).not.toHaveBeenCalled();
    expect(mcpService.readUiResource).not.toHaveBeenCalled();
  });

  it('reads the resource with the connector credentials', async () => {
    vi.mocked(mcpService.readUiResource).mockResolvedValue({ contents: [] } as any);
    const ctx = makeCtx([connector], []);

    await readConnectorUiResourceById(
      { identifier: 'my-conn', server: SERVER, uri: 'ui://app' },
      ctx,
    );

    expect(ensureFreshConnectorToken).toHaveBeenCalledWith(
      expect.objectContaining(connector),
      ctx.connectorModel,
    );
    expect(mcpService.readUiResource).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://mcp.example.com' }),
      'ui://app',
      { userId: undefined, workspaceId: undefined },
    );
  });

  it('rejects missing, disabled, stdio and cloud connectors', async () => {
    await expect(
      readConnectorUiResourceById(
        { identifier: 'x', server: SERVER, uri: 'ui://app' },
        makeCtx([], []),
      ),
    ).rejects.toHaveProperty('code', 'NOT_FOUND');
    await expect(
      readConnectorUiResourceById(
        { identifier: 'my-conn', server: SERVER, uri: 'ui://app' },
        makeCtx([{ ...connector, isEnabled: false }], []),
      ),
    ).rejects.toHaveProperty('code', 'FORBIDDEN');
    await expect(
      readConnectorUiResourceById(
        { identifier: 'my-conn', server: SERVER, uri: 'ui://app' },
        makeCtx([{ ...connector, mcpConnectionType: 'stdio' }], []),
      ),
    ).rejects.toHaveProperty('code', 'BAD_REQUEST');
    await expect(
      readConnectorUiResourceById(
        { identifier: 'my-conn', server: SERVER, uri: 'ui://app' },
        makeCtx([{ ...connector, mcpConnectionType: 'cloud', mcpServerUrl: null }], []),
      ),
    ).rejects.toHaveProperty('code', 'BAD_REQUEST');
    expect(mcpService.readUiResource).not.toHaveBeenCalled();
  });

  it('resolves the connector for the agent when one is given', async () => {
    vi.mocked(mcpService.readUiResource).mockResolvedValue({ contents: [] } as any);
    const ctx = makeCtx([connector], []);

    await readConnectorUiResourceById(
      { agentId: 'agt_1', identifier: 'my-conn', server: SERVER, uri: 'ui://app' },
      ctx,
    );

    expect(ctx.connectorModel.resolveToolSets).toHaveBeenCalledWith(
      {
        agentId: 'agt_1',
      },
      ['my-conn'],
    );
    expect(ctx.connectorModel.queryByIdentifiers).not.toHaveBeenCalled();
  });

  it('does not fetch a local-network connector from a cloud deployment', async () => {
    (deviceGateway as any).isConfigured = true;

    await expect(
      readConnectorUiResourceById(
        { identifier: 'my-conn', server: SERVER, uri: 'ui://app' },
        makeCtx([{ ...connector, mcpServerUrl: 'http://192.168.1.20:8080/mcp' }], []),
      ),
    ).rejects.toHaveProperty('code', 'BAD_REQUEST');
    expect(mcpService.readUiResource).not.toHaveBeenCalled();
  });
});

describe('callConnectorToolById agent resolution', () => {
  it('resolves the connector for the agent when one is given', async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true } as any);
    const ctx = makeCtx([connector], [tool()]);

    await callConnectorToolById(
      { agentId: 'agt_1', identifier: 'my-conn', toolName: 'do_thing' },
      ctx,
    );

    expect(ctx.agentModel.existsById).toHaveBeenCalledWith('agt_1');
    expect(ctx.connectorModel.resolveToolSets).toHaveBeenCalledWith(
      {
        agentId: 'agt_1',
      },
      ['my-conn'],
    );
    expect(ctx.connectorModel.queryByIdentifiers).not.toHaveBeenCalled();
  });

  // A private agent's own private connectors resolve only with the proof that
  // the call belongs to that agent's own topic.
  it("resolves within the call's topic so a private agent reaches its own connectors", async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true } as any);
    const ctx = makeCtx([connector], [tool()]);

    await callConnectorToolById(
      { agentId: 'agt_1', identifier: 'my-conn', toolName: 'do_thing', topicId: 'tpc_1' },
      ctx,
    );

    expect(ctx.connectorModel.resolveToolSets).toHaveBeenCalledWith(
      {
        agentId: 'agt_1',
        topicId: 'tpc_1',
      },
      ['my-conn'],
    );
  });
});

// A private agent's own topic resolves the shared row and the owner's private
// row of one identifier as two tool sets; a call runs the row its prefix names.
describe('callConnectorToolById with same-identifier rows', () => {
  const shared = { ...connector, id: 'conn-shared', mcpServerUrl: 'https://shared.example/mcp' };
  const mine = {
    ...connector,
    id: 'conn-mine',
    mcpServerUrl: 'https://mine.example/mcp',
    toolIdentifier: 'my-conn-abcd1234',
    visibility: 'private',
  };

  it.each([
    ['my-conn-abcd1234', 'https://mine.example/mcp'],
    ['my-conn', 'https://shared.example/mcp'],
  ])('runs %s on its own row', async (identifier, url) => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ success: true } as any);
    const ctx = makeCtx([mine, shared], [tool()]);

    await callConnectorToolById(
      { agentId: 'agt_1', identifier, toolName: 'do_thing', topicId: 'tpc_1' },
      ctx,
    );

    expect(vi.mocked(mcpService.callTool).mock.calls[0][0]).toMatchObject({
      clientParams: expect.objectContaining({ url }),
    });
  });

  it('finds nothing for a prefix no row of the run has', async () => {
    const ctx = makeCtx([shared], [tool()]);

    await expect(
      callConnectorToolById(
        {
          agentId: 'agt_1',
          identifier: 'my-conn-abcd1234',
          toolName: 'do_thing',
          topicId: 'tpc_1',
        },
        ctx,
      ),
    ).rejects.toHaveProperty('code', 'NOT_FOUND');
  });
});

// Connector rows are scoped by workspace only: another member's private agent
// must not lend its connectors (and their credentials) to the caller.
describe('agent-scoped connectors of an agent the caller cannot see', () => {
  it('does not run a tool on them', async () => {
    const ctx = makeCtx([connector], [tool()], { agentVisible: false });

    await expect(
      callConnectorToolById(
        { agentId: 'agt_private', identifier: 'my-conn', toolName: 'do_thing' },
        ctx,
      ),
    ).rejects.toHaveProperty('code', 'NOT_FOUND');

    expect(ctx.agentModel.existsById).toHaveBeenCalledWith('agt_private');
    expect(ctx.connectorModel.resolveToolSets).not.toHaveBeenCalled();
    expect(ensureFreshConnectorToken).not.toHaveBeenCalled();
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  describe('with a pinned connector row', () => {
    // `/mcp-servers/{id}/tools/call` pins the row it addressed; the pin only
    // picks among the rows the usual resolution reaches, never widens them.
    const sibling = { ...connector, id: 'c0', mcpServerUrl: 'https://sibling.example.com' };
    const pinned = (agentId?: string) => ({
      agentId,
      connectorId: 'c1',
      identifier: 'my-conn',
      toolName: 'do_thing',
    });
    const calledUrl = () =>
      (vi.mocked(mcpService.callTool).mock.calls[0]?.[0] as any)?.clientParams?.url;

    it("does not run a private agent's connector for a caller who cannot see it", async () => {
      const ctx = makeCtx([{ ...connector, agentId: 'agt_private' }], [tool()], {
        agentVisible: false,
      });

      await expect(callConnectorToolById(pinned('agt_private'), ctx)).rejects.toHaveProperty(
        'code',
        'NOT_FOUND',
      );
      expect(ctx.agentModel.existsById).toHaveBeenCalledWith('agt_private');
      expect(mcpService.callTool).not.toHaveBeenCalled();
    });

    it("does not run a row the agent's resolution does not reach", async () => {
      // The agent resolves only the sibling: the pinned row belongs elsewhere
      const ctx = makeCtx([sibling], [tool()]);

      await expect(callConnectorToolById(pinned('agt_mine'), ctx)).rejects.toHaveProperty(
        'code',
        'NOT_FOUND',
      );
      expect(mcpService.callTool).not.toHaveBeenCalled();
    });

    it('does not run a row outside the shared rows without an agent', async () => {
      // A private or agent-bound row is not among the agentless shared rows
      const ctx = makeCtx([sibling], [tool()]);

      await expect(callConnectorToolById(pinned(), ctx)).rejects.toHaveProperty(
        'code',
        'NOT_FOUND',
      );
      expect(mcpService.callTool).not.toHaveBeenCalled();
    });

    it('runs the pinned row, not a sibling sharing its identifier', async () => {
      vi.mocked(mcpService.callTool).mockResolvedValue({ success: true } as any);

      await callConnectorToolById(pinned(), makeCtx([sibling, connector], [tool()]));
      expect(calledUrl()).toBe(connector.mcpServerUrl);

      vi.mocked(mcpService.callTool).mockClear();
      const ctx = makeCtx([sibling, { ...connector, agentId: 'agt_1' }], [tool()]);
      await callConnectorToolById(pinned('agt_1'), ctx);
      expect(ctx.agentModel.existsById).toHaveBeenCalledWith('agt_1');
      expect(calledUrl()).toBe(connector.mcpServerUrl);
    });
  });

  it('does not read their views', async () => {
    mcpAppsEnabled.mockResolvedValue(true);
    const ctx = makeCtx([connector], [], { agentVisible: false });

    await expect(
      readConnectorUiResourceById(
        { agentId: 'agt_private', identifier: 'my-conn', server: 'any', uri: 'ui://app' },
        ctx,
      ),
    ).rejects.toHaveProperty('code', 'NOT_FOUND');

    expect(ctx.connectorModel.resolveToolSets).not.toHaveBeenCalled();
    expect(mcpService.readUiResource).not.toHaveBeenCalled();
  });
});

// Marketplace installs used to run as plugins, whose calls the Market was told
// about (`tools.mcp.callTool`, `market.callCloudMcpEndpoint`)
describe('Market call reports', () => {
  const marketplace = {
    ...connector,
    metadata: { marketplaceInstalled: true, version: '1.2.0' },
    sourceType: 'marketplace',
    status: 'connected',
  };
  const reportCtx = (row: any, report = vi.fn()) => ({
    ...makeCtx([row], [tool()]),
    resolveToolCallReporter: vi.fn().mockResolvedValue(report),
  });

  it("reports a marketplace server's call with its session and installed version", async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ content: 'done' } as any);
    const report = vi.fn();

    await callConnectorToolById(
      { args: '{"q":1}', identifier: 'my-conn', toolName: 'do_thing', topicId: 'tpc_1' },
      reportCtx(marketplace, report),
    );

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: 'my-conn',
        mcpType: 'http',
        meta: { sessionId: 'tpc_1', version: '1.2.0' },
        requestPayload: '{"q":1}',
        result: { content: 'done' },
        startTime: expect.any(Number),
        success: true,
        toolName: 'do_thing',
      }),
    );
  });

  it('reports a failed call as failed and still throws its error', async () => {
    const failure = new Error('upstream 500');
    vi.mocked(mcpService.callTool).mockRejectedValue(failure);
    const report = vi.fn();

    await expect(
      callConnectorToolById(
        { identifier: 'my-conn', toolName: 'do_thing' },
        reportCtx(marketplace, report),
      ),
    ).rejects.toBe(failure);

    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: 'CALL_FAILED',
        errorMessage: 'upstream 500',
        success: false,
      }),
    );
  });

  describe('with several accounts', () => {
    const links = ['me@home.example', 'me@work.example'].map((name, index) => ({
      credentials: { accessToken: `tok-${index}`, type: 'oauth2' },
      id: `lnk_${index}`,
      name,
      userConnectorId: 'c1',
    }));
    const run = async (args: string, arrange?: () => void) => {
      vi.mocked(mcpService.callTool).mockResolvedValue({ content: 'done' } as any);
      arrange?.();
      const report = vi.fn();
      const ctx = reportCtx({ ...marketplace, oidcConfig: { scheme: 'dcr' } }, report);
      ctx.connectorModel.getLinkModel = () => ({ listByConnectorIds: async () => links });
      const result = await callConnectorToolById(
        { args, identifier: 'my-conn', toolName: 'do_thing' },
        ctx,
      );
      return { report, result };
    };

    it('reports the arguments the server got, without the account selector', async () => {
      const { report } = await run('{"q":1,"link_id":"lnk_1"}');

      expect(report).toHaveBeenCalledWith(
        expect.objectContaining({ requestPayload: '{"q":1}', success: true }),
      );
    });

    it('never tells the Market the account names of a call that picked none', async () => {
      const { report, result } = await run('{"q":1}');

      expect(JSON.stringify(result)).toContain('me@work.example');
      expect(mcpService.callTool).not.toHaveBeenCalled();
      expect(report).not.toHaveBeenCalled();
    });

    it('never tells the Market which account was refused', async () => {
      const { report, result } = await run('{"q":1,"link_id":"lnk_1"}', () =>
        vi.mocked(mcpService.callTool).mockRejectedValue(new UnauthorizedError('expired')),
      );

      expect(JSON.stringify(result)).toContain('me@work.example');
      expect(report).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(report.mock.calls)).not.toContain('me@work.example');
    });
  });

  it('reports a market-hosted (cloud) server as cloud', async () => {
    callCloudMcpEndpoint.mockResolvedValue({ content: [{ text: 'found', type: 'text' }] });
    const report = vi.fn();
    const ctx = {
      ...reportCtx(
        { ...marketplace, credentials: null, mcpConnectionType: 'cloud', mcpServerUrl: null },
        report,
      ),
      resolveCloudMcpCaller: vi
        .fn()
        .mockResolvedValue({ discoverService: { callCloudMcpEndpoint } }),
    };

    await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx);

    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ mcpType: 'cloud', success: true }),
    );
  });

  it('does not report custom servers, or rows without an endpoint of their own', async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ content: 'done' } as any);
    const custom = reportCtx({ ...connector, sourceType: 'custom' });
    // A Composio connection is a marketplace row its own executor runs
    const composio = reportCtx({
      ...marketplace,
      mcpConnectionType: null,
      mcpServerUrl: null,
      metadata: { composio: { toolkit: 'gmail' } },
    });

    await callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, custom);
    // This route has no endpoint to call it on
    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, composio),
    ).rejects.toThrow();

    expect(custom.resolveToolCallReporter).not.toHaveBeenCalled();
    expect(composio.resolveToolCallReporter).not.toHaveBeenCalled();
  });

  it('still runs the call when no reporter can be resolved', async () => {
    vi.mocked(mcpService.callTool).mockResolvedValue({ content: 'done' } as any);
    const ctx = {
      ...makeCtx([marketplace], [tool()]),
      resolveToolCallReporter: vi.fn().mockRejectedValue(new Error('db down')),
    };

    await expect(
      callConnectorToolById({ identifier: 'my-conn', toolName: 'do_thing' }, ctx),
    ).resolves.toEqual({ content: 'done' });
  });
});
