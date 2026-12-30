// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deviceGateway } from '@/server/services/deviceGateway';
import {
  resolveMcpClientKinds,
  resolveMcpDeviceFeatures,
} from '@/server/services/deviceGateway/deviceChannels';
import { getMcpParamsFingerprint } from '@/server/services/mcp/deviceView';
import { isMcpAppsEnabled } from '@/server/services/mcp/featureGate';

import { ToolExecutionService } from '../index';

const row = vi.hoisted(() => ({ boundDeviceId: '', workspaceId: null as string | null }));
vi.mock('@/database/models/connector', () => ({
  ConnectorModel: vi.fn(function () {
    return {
      resolveToolSets: async () => [
        {
          id: 'c',
          identifier: 'apps',
          isEnabled: true,
          mcpConnectionType: 'stdio',
          metadata: { boundDeviceId: row.boundDeviceId },
          toolIdentifier: 'apps',
          workspaceId: row.workspaceId,
        },
      ],
    };
  }),
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => ({}) },
}));
vi.mock('@/server/services/mcp/featureGate', () => ({ isMcpAppsEnabled: vi.fn() }));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { executeMcpCall: vi.fn(), isConfigured: true },
}));
vi.mock('@/server/services/deviceGateway/deviceChannels', () => ({
  resolveMcpClientKinds: vi.fn(async () => ['cli']),
  resolveMcpDeviceFeatures: vi.fn(),
}));
vi.mock('@/server/services/deviceGateway/dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: async () => undefined,
}));
vi.mock('@/server/services/mcp/deviceTunnel', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBoundMcpDevice: async ({ binding }: any) => ({
    clientKinds: ['cli'],
    deviceId: binding.deviceId,
    workspaceId: binding.workspaceId,
  }),
}));

/** A stdio MCP Apps server, run on the user's device through `lh connect`. */
const stdio = {
  args: ['server.mjs'],
  command: 'node',
  env: { A: '1' },
  name: 'apps',
  type: 'stdio',
};
const payload = {
  apiName: 'show',
  arguments: '{}',
  id: 'call',
  identifier: 'apps',
  type: 'mcp',
} as any;
const run = (
  manifest: Record<string, unknown>,
  workspaceId?: string,
  activeDeviceScope?: 'personal',
) =>
  new ToolExecutionService({
    builtinToolsExecutor: {} as never,
    mcpService: { callTool: vi.fn() } as never,
  }).executeTool(payload, {
    activeDeviceId: 'nas',
    activeDeviceScope,
    serverDB: {},
    toolManifestMap: { apps: manifest },
    userId: 'me',
    ...(workspaceId && { workspaceId }),
  } as any);
const connectorManifest = { connector: { id: 'c', identifier: 'apps' }, mcpParams: stdio };
const sentParams = () => vi.mocked(deviceGateway.executeMcpCall).mock.calls[0][0].params;

describe('ToolExecutionService — MCP Apps views of a tunneled call', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    row.boundDeviceId = '';
    row.workspaceId = null;
    vi.mocked(isMcpAppsEnabled).mockResolvedValue(true);
    vi.mocked(resolveMcpDeviceFeatures).mockResolvedValue(['apps']);
    vi.mocked(deviceGateway.executeMcpCall).mockResolvedValue({
      content: 'shown',
      state: {
        content: [{ text: 'shown', type: 'text' }],
        mcpApp: { resourceUri: 'ui://apps/view', server: 'fingerprint-of-what-the-device-spawned' },
      },
      success: true,
    });
  });

  it("keeps a connector's view, relayed through the device that ran it", async () => {
    const result = await run(connectorManifest, 'ws1', 'personal');

    expect(sentParams()).toMatchObject({ mcpCall: { mcpApps: true } });
    expect(resolveMcpDeviceFeatures).toHaveBeenCalledWith('me', {
      clientKinds: ['cli'],
      deviceId: 'nas',
      workspaceId: undefined,
    });
    expect(result.content).toBe('shown');
    expect((result.state as any).mcpApp).toEqual({
      relayDeviceId: 'nas',
      resourceUri: 'ui://apps/view',
      server: await getMcpParamsFingerprint(stdio as any),
    });
  });

  it("gives a plain result from a device client that can't serve views", async () => {
    vi.mocked(resolveMcpDeviceFeatures).mockResolvedValue([]);

    const result = await run(connectorManifest);

    expect(sentParams()).not.toHaveProperty('mcpCall');
    expect(result.state).not.toHaveProperty('mcpApp');
  });

  it('gives a plain result while MCP Apps are off, without asking the device', async () => {
    vi.mocked(isMcpAppsEnabled).mockResolvedValue(false);

    const result = await run(connectorManifest);

    expect(resolveMcpDeviceFeatures).not.toHaveBeenCalled();
    expect(sentParams()).not.toHaveProperty('mcpCall');
    expect(result.state).not.toHaveProperty('mcpApp');
  });

  it("drops a plugin's view: no server route reads it back from the device", async () => {
    const result = await run({ mcpParams: stdio });

    expect(sentParams()).not.toHaveProperty('mcpCall');
    expect(result.state).not.toHaveProperty('mcpApp');
  });

  // Only views the connector routes can relay back are kept (resolveConnectorDevice)
  it("drops the view of a shared connector that isn't bound to a device", async () => {
    row.workspaceId = 'ws1';

    const result = await run(connectorManifest, 'ws1');

    expect(deviceGateway.executeMcpCall).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'nas', workspaceId: 'ws1' }),
      undefined,
    );
    expect(sentParams()).not.toHaveProperty('mcpCall');
    expect(result.state).not.toHaveProperty('mcpApp');
  });

  it('does not tunnel an unbound workspace connector to the active personal device', async () => {
    row.workspaceId = 'ws1';

    const result = await run(connectorManifest, 'ws1', 'personal');

    expect(result.success).toBe(false);
    expect(result.content).toContain('Select a device in this workspace');
    expect(deviceGateway.executeMcpCall).not.toHaveBeenCalled();
  });

  it('asks for a new message when the connector device binding changes', async () => {
    row.workspaceId = 'ws1';
    row.boundDeviceId = 'new-device';
    const bound = { ...stdio, boundDevice: { deviceId: 'previous-device', workspaceId: 'ws1' } };

    const result = await run({ ...connectorManifest, mcpParams: bound }, 'ws1', 'personal');

    expect(result.success).toBe(false);
    expect(result.content).toBe(
      'The connector device binding changed. Ask the user to send a new message to retry.',
    );
    expect(deviceGateway.executeMcpCall).not.toHaveBeenCalled();
  });

  it('does not send an unbound personal connector to a workspace device', async () => {
    const result = await run(connectorManifest, 'ws1');

    expect(result).toMatchObject({
      content: expect.stringContaining('Switch to a personal device'),
      error: { code: 'MCP_DEVICE_UNAVAILABLE' },
      success: false,
    });
    expect(result.content).toContain('bind the connector');
    expect(resolveMcpClientKinds).not.toHaveBeenCalled();
    expect(deviceGateway.executeMcpCall).not.toHaveBeenCalled();
  });

  it('runs a bound personal connector on its device even in workspace device mode', async () => {
    row.boundDeviceId = 'my-laptop';
    const bound = { ...stdio, boundDevice: { deviceId: 'my-laptop' } };

    const result = await run({ ...connectorManifest, mcpParams: bound }, 'ws1');

    expect(result.success).toBe(true);
    expect(deviceGateway.executeMcpCall).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'my-laptop', workspaceId: undefined }),
      undefined,
    );
  });

  it("keeps the view of a shared connector bound to a device, in that device's pool", async () => {
    row.workspaceId = 'ws1';
    row.boundDeviceId = 'ws-nas';
    const bound = { ...stdio, boundDevice: { deviceId: 'ws-nas', workspaceId: 'ws1' } };

    const result = await run({ ...connectorManifest, mcpParams: bound }, 'ws1', 'personal');

    expect((result.state as any).mcpApp).toMatchObject({
      relayDeviceId: 'ws-nas',
      relayWorkspaceId: 'ws1',
    });
  });
});

describe('ToolExecutionService — what the model reads of a tunneled call', () => {
  const structuredContent = { temperature: 20 };
  const answer = (text: string, state: Record<string, unknown> = {}, success = true) =>
    vi.mocked(deviceGateway.executeMcpCall).mockResolvedValue({
      content: text,
      state: { content: text ? [{ text, type: 'text' }] : [], structuredContent, ...state },
      success,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    row.boundDeviceId = '';
    row.workspaceId = null;
    vi.mocked(isMcpAppsEnabled).mockResolvedValue(true);
    vi.mocked(resolveMcpDeviceFeatures).mockResolvedValue(['apps']);
  });

  it('reads the structured output of a tool that answers with nothing else', async () => {
    answer('');
    expect((await run(connectorManifest)).content).toBe('{"temperature":20}');
  });

  it('reads structured output the text does not carry', async () => {
    answer('Sunny');
    expect((await run(connectorManifest)).content).toBe('Sunny\n\n{"temperature":20}');
  });

  it('reads output that the text already serializes once', async () => {
    answer('{ "temperature": 20 }');
    expect((await run(connectorManifest)).content).toBe('{ "temperature": 20 }');
  });

  it('keeps structured output for the view when the result has one', async () => {
    answer('shown', { mcpApp: { resourceUri: 'ui://apps/view' } });
    expect((await run(connectorManifest)).content).toBe('shown');
  });

  it('reads it when the view the device names is dropped', async () => {
    vi.mocked(isMcpAppsEnabled).mockResolvedValue(false);
    answer('shown', { mcpApp: { resourceUri: 'ui://apps/view' } });
    expect((await run(connectorManifest)).content).toBe('shown\n\n{"temperature":20}');
  });

  // Recorded from the Python MCP SDK 1.30.0; the device stored the image under a key
  const base64 = Buffer.alloc(30_720, 7).toString('base64');
  const caption = { text: 'caption', type: 'text' };
  const png = { data: 'mcp/images/a.png', mimeType: 'image/png', type: 'image' };
  const link = '![](https://files.example.com/a.png)';
  const copyOf = (block: object) => ({ ...block, _meta: null, annotations: null });
  const pngCopy = copyOf({ ...png, data: base64 });
  const long = 'line of text\n'.repeat(1400);
  it.each([
    ['str', long, [{ text: long, type: 'text' }], { result: long }],
    [
      'list[str]',
      'a\n\nb',
      [
        { text: 'a', type: 'text' },
        { text: 'b', type: 'text' },
      ],
      { result: ['a', 'b'] },
    ],
    [
      'list[TextContent | ImageContent]',
      `caption\n\n${link}`,
      [caption, png],
      { result: [copyOf(caption), pngCopy] },
    ],
    ['ImageContent', link, [png], pngCopy],
  ])('reads what a Python tool returns as %s once', async (_, text, content, structured) => {
    answer(text, { content, structuredContent: structured });
    expect((await run(connectorManifest)).content).toBe(text);
  });

  it('keeps the plain text of a client that sends no state', async () => {
    vi.mocked(deviceGateway.executeMcpCall).mockResolvedValue({ content: 'ok', success: true });
    expect((await run(connectorManifest)).content).toBe('ok');
  });
});

describe('ToolExecutionService — MCP session owner of a server-side connector call', () => {
  const http = { name: 'apps', type: 'http', url: 'https://mcp.example.com' };

  beforeEach(() => {
    vi.clearAllMocks();
    row.boundDeviceId = '';
    row.workspaceId = null;
    vi.mocked(isMcpAppsEnabled).mockResolvedValue(false);
    (deviceGateway as { isConfigured: boolean }).isConfigured = false;
  });

  it.each([
    { connectorWorkspace: null, expected: undefined },
    { connectorWorkspace: 'ws1', expected: 'ws1' },
  ])(
    "keys the session by the connector's workspace ($connectorWorkspace), as its view calls are",
    async ({ connectorWorkspace, expected }) => {
      row.workspaceId = connectorWorkspace;
      const callTool = vi.fn().mockResolvedValue({ content: 'ok', success: true });

      await new ToolExecutionService({
        builtinToolsExecutor: {} as never,
        mcpService: { callTool } as never,
      }).executeTool(payload, {
        serverDB: {},
        toolManifestMap: { apps: { connector: { id: 'c', identifier: 'apps' }, mcpParams: http } },
        userId: 'me',
        workspaceId: 'ws1',
      } as any);

      expect(callTool).toHaveBeenCalledWith(
        expect.objectContaining({ owner: { userId: 'me', workspaceId: expected } }),
      );
    },
  );
});
