// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MCPService } from '@/server/services/mcp';

import { ToolExecutionService } from './index';

const mocks = vi.hoisted(() => ({
  callCloudMcpEndpoint: vi.fn(),
  uploadBase64: vi.fn(),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { uploadBase64: mocks.uploadBase64 };
  }),
}));
vi.mock('@/server/services/discover', () => ({
  DiscoverService: vi.fn(function () {
    return { callCloudMcpEndpoint: mocks.callCloudMcpEndpoint };
  }),
}));
vi.mock('@/server/services/mcp/featureGate', () => ({ isMcpAppsEnabled: async () => false }));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { executeMcpCall: vi.fn(), isConfigured: false },
}));
vi.mock('./serverRuntimes/resolveWorkspaceScope', () => ({
  resolveContentWorkspaceId: async () => undefined,
  resolveRunWorkspaceId: async () => undefined,
}));

const screenshot = 'c2NyZWVuc2hvdC1ieXRlcw==';
const storedUrl = 'https://app.lobehub.com/f/file_k9xykGzhcdG9';
const blocks = [
  { text: 'Screenshot taken', type: 'text' },
  { data: screenshot, mimeType: 'image/png', type: 'image' },
];

// The MCP server's result goes through MCPService's real processing, with the
// media processor the run hands it; only the remote call itself is replaced.
const service = new ToolExecutionService({
  builtinToolsExecutor: {} as never,
  mcpService: {
    callTool: async ({ processContentBlocks }: { processContentBlocks?: any }) =>
      MCPService.processToolCallResult(
        { content: blocks, isError: false } as never,
        processContentBlocks,
      ),
  } as never,
});

const runTool = (mcpParams: Record<string, unknown>) =>
  service.executeTool(
    { apiName: 'take_screenshot', arguments: '{}', id: 'call', identifier: 'shots', type: 'mcp' },
    {
      serverDB: {},
      toolManifestMap: { shots: { mcpParams } },
      userId: 'user-1',
    } as never,
  );

describe('ToolExecutionService MCP result images', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.uploadBase64.mockResolvedValue({ fileId: 'file_1', key: 'mcp/a.png', url: storedUrl });
    mocks.callCloudMcpEndpoint.mockResolvedValue({ content: blocks, isError: false });
  });

  it('stores an HTTP MCP image and gives it to the model as state.images, not base64 text', async () => {
    const result = await runTool({ name: 'shots', type: 'http', url: 'https://mcp.example.com' });

    expect(result.success).toBe(true);
    expect(result.state).toMatchObject({ images: [{ mediaType: 'image/png', url: storedUrl }] });
    expect(result.content).not.toContain(screenshot);
    // The model reads the images themselves, so the text does not list them again
    expect(JSON.parse(result.content).state).not.toHaveProperty('images');
  });

  it('stores a cloud MCP image and carries it on state.images', async () => {
    const result = await runTool({ name: 'shots', type: 'cloud' });

    expect(result.success).toBe(true);
    expect(result.state).toMatchObject({ images: [{ mediaType: 'image/png', url: storedUrl }] });
    expect(result.content).toBe(`Screenshot taken\n\n![](${storedUrl})`);
  });
});
