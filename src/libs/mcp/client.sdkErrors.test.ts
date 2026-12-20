import { McpProtocolClient } from '@lobechat/mcp-elicitation';
import {
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MCPClient } from './client';

const httpClient = (elicitationEnabled = false) =>
  new MCPClient(
    { name: 'test', type: 'http', url: 'https://mcp.example.com' },
    { elicitationEnabled },
  );
const httpError = (status: number) =>
  new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, 'Error POSTing to endpoint', { status });
afterEach(() => vi.restoreAllMocks());

describe('MCP SDK v2 error handling', () => {
  it.each([httpError(403), new UnauthorizedError()])(
    'classifies negotiation authorization failures: %s',
    async (error) => {
      vi.spyOn(McpProtocolClient.prototype, 'connect').mockRejectedValue(error);
      await expect(httpClient().initialize()).rejects.toMatchObject({
        data: { type: 'AUTHORIZATION_ERROR' },
      });
    },
  );

  it.each([
    [new SdkError(SdkErrorCode.RequestTimeout, 'probe timed out'), 'INITIALIZATION_TIMEOUT'],
    [
      new SdkHttpError(SdkErrorCode.EraNegotiationFailed, 'probe HTTP 503', { status: 503 }),
      'CONNECTION_FAILED',
    ],
  ])('classifies failed discovery: %s', async (error, type) => {
    vi.spyOn(McpProtocolClient.prototype, 'connect').mockRejectedValue(error);
    await expect(httpClient().initialize()).rejects.toMatchObject({ data: { type } });
  });

  it('never retries a modern HTTP 404 as a stale session', async () => {
    vi.spyOn(McpProtocolClient.prototype, 'getProtocolEra').mockReturnValue('modern');
    vi.spyOn(McpProtocolClient.prototype, 'callTool').mockRejectedValue(httpError(404));
    await expect(httpClient().callTool('test', {})).rejects.toMatchObject({ status: 404 });
  });

  it('reports a legacy HTTP 404 on a resource read as a stale session', async () => {
    vi.spyOn(McpProtocolClient.prototype, 'getProtocolEra').mockReturnValue('legacy');
    vi.spyOn(McpProtocolClient.prototype, 'readResource').mockRejectedValue(httpError(404));
    await expect(httpClient().readResource('ui://app')).rejects.toThrow('NoValidSessionId');
  });

  it('passes a modern HTTP 404 on a resource read through unchanged', async () => {
    vi.spyOn(McpProtocolClient.prototype, 'getProtocolEra').mockReturnValue('modern');
    vi.spyOn(McpProtocolClient.prototype, 'readResource').mockRejectedValue(httpError(404));
    await expect(httpClient().readResource('ui://app')).rejects.toMatchObject({ status: 404 });
  });

  it('does not swallow an unsupported input result as a completed tool error', async () => {
    vi.spyOn(McpProtocolClient.prototype, 'callTool').mockRejectedValue(
      new SdkError(SdkErrorCode.UnsupportedResultType, 'input_required', {
        resultType: 'input_required',
        method: 'tools/call',
      }),
    );
    await expect(
      httpClient(true).callTool('test', {}, { host: { request: vi.fn() } }),
    ).rejects.toMatchObject({ code: SdkErrorCode.UnsupportedResultType });
    await expect(httpClient().callTool('test', {})).resolves.toMatchObject({ isError: true });
  });

  it('classifies initialize HTTP 401 without a status in the message', async () => {
    vi.spyOn(McpProtocolClient.prototype, 'connect').mockRejectedValue(httpError(401));
    await expect(httpClient().initialize()).rejects.toMatchObject({
      data: { type: 'AUTHORIZATION_ERROR' },
    });
  });

  it.each(['listTools', 'listResources', 'listPrompts', 'callTool'] as const)(
    'maps %s HTTP 404 to an expired session',
    async (method) => {
      vi.spyOn(McpProtocolClient.prototype, method).mockRejectedValue(httpError(404));
      const client = httpClient();
      await expect(
        method === 'callTool' ? client.callTool('test', {}) : client[method](),
      ).rejects.toThrow('NoValidSessionId');
    },
  );

  it('classifies a closed stdio connection even when the process produced no diagnostics', async () => {
    vi.spyOn(McpProtocolClient.prototype, 'connect').mockRejectedValue(
      new SdkError(SdkErrorCode.ConnectionClosed, 'Connection closed'),
    );
    const client = new MCPClient({
      name: 'test',
      type: 'stdio',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
    });
    await expect(client.initialize()).rejects.toMatchObject({
      data: { type: 'CONNECTION_FAILED' },
    });
  });

  it('closes the SDK client so pending requests and transport are cleaned up', async () => {
    const close = vi.spyOn(McpProtocolClient.prototype, 'close').mockResolvedValue();
    await httpClient().disconnect();
    expect(close).toHaveBeenCalledOnce();
  });
});
