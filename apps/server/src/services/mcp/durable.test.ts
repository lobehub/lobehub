import { beforeEach, describe, expect, it, vi } from 'vitest';

import { publicToolResult } from './durable';
import { MCPService } from './index';

const client = vi.hoisted(() => ({
  init: vi.fn(),
  close: vi.fn(),
  call: vi.fn(),
  catalog: vi.fn(),
}));
vi.mock('@/libs/mcp', () => ({
  MCPClient: class {
    initialize = client.init;
    listTools = client.catalog;
    callTool = client.call;
    disconnect = client.close;
  },
}));
const tool = {
  name: 'read',
  inputSchema: { type: 'object', required: ['key'], properties: { key: { type: 'string' } } },
};
const service = new MCPService();
const input = () => ({
  argsStr: '{"key":"test"}',
  clientParams: { type: 'http' as const, name: 'test', url: 'https://fixture.invalid/mcp' },
  dispatch: { signal: new AbortController().signal, onProgress: vi.fn() },
  owner: { userId: 'user' },
  toolName: 'read',
});
beforeEach(() => {
  vi.resetAllMocks();
  client.init.mockResolvedValue(undefined);
  client.close.mockResolvedValue(undefined);
  client.catalog.mockResolvedValue([tool]);
  client.call.mockResolvedValue({
    content: [],
    structuredContent: { answer: 42, _meta: { private: true } },
  });
});

describe('owned MCP dispatch', () => {
  it('checks automatic authorization against a fresh read-only declaration before calling', async () => {
    const request = input();
    const invoke = () =>
      service.callTool({ ...request, dispatch: { ...request.dispatch, requireReadOnly: true } });
    for (const annotations of [
      undefined,
      { readOnlyHint: false },
      { readOnlyHint: true, destructiveHint: true },
    ]) {
      client.catalog.mockResolvedValueOnce([{ ...tool, annotations }]);
      await expect(invoke()).resolves.toMatchObject({ success: false });
    }
    expect(client.call).not.toHaveBeenCalled();
    client.catalog.mockResolvedValueOnce([{ ...tool, annotations: { readOnlyHint: true } }]);
    await expect(invoke()).resolves.toMatchObject({ success: true });
    expect(client.call).toHaveBeenCalledTimes(1);
  });
  it('uses one scoped session for a grant, preserves structured data and drops private app metadata', async () => {
    const request = input();
    const result = await service.callTool(request);
    expect(result).toMatchObject({ content: '{"answer":42}', success: true });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(client.call).toHaveBeenCalledWith('read', { key: 'test' }, request.dispatch);
    expect(client.close).toHaveBeenCalledTimes(1);
    await service.callTool(input());
    expect(client.init).toHaveBeenCalledTimes(2);
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it.each(['NoValidSessionId', 'Connection closed', 'Request timeout'])(
    'never replays a tool after %s',
    async (message) => {
      client.call.mockRejectedValueOnce(new Error(message));
      await expect(service.callTool(input())).rejects.toThrow(message);
      expect(client.call).toHaveBeenCalledTimes(1);
      expect(client.close).toHaveBeenCalledTimes(1);
    },
  );
  it('distinguishes empty success and tool errors from transport loss', async () => {
    client.call
      .mockResolvedValueOnce({ content: [] })
      .mockResolvedValueOnce({ isError: true, content: [{ type: 'text', text: 'failure' }] });
    await expect(service.callTool(input())).resolves.toMatchObject({ content: '', success: true });
    await expect(service.callTool(input())).resolves.toMatchObject({
      content: 'failure',
      success: false,
    });
  });
  it('refuses a changed remote schema even when the arguments still validate', async () => {
    const request = input();
    expect(
      await service.callTool({
        ...request,
        dispatch: { ...request.dispatch, expectedSchema: { type: 'object' } },
      }),
    ).toMatchObject({ success: false });
    expect(client.call).not.toHaveBeenCalled();
    expect(
      await service.callTool({
        ...request,
        dispatch: { ...request.dispatch, expectedSchema: tool.inputSchema },
      }),
    ).toMatchObject({ success: true });
    expect(client.call).toHaveBeenCalledTimes(1);
  });
  it('accepts explicit 2020-12 schemas and refuses an invalid output contract before dispatch', async () => {
    const current = {
      ...tool,
      outputSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        required: ['answer'],
        properties: { answer: { type: 'integer' } },
      },
    };
    client.catalog.mockResolvedValueOnce([current]);
    expect(await service.callTool(input())).toMatchObject({
      success: true,
      content: '{"answer":42}',
    });
    for (const outputSchema of [
      { $ref: 'https://fixture.invalid/no-network' },
      { $async: true, type: 'object' },
      { type: 'private-invalid' },
    ]) {
      client.catalog.mockResolvedValueOnce([{ ...tool, outputSchema }]);
      expect(await service.callTool(input())).toMatchObject({ success: false });
    }
    expect(client.call).toHaveBeenCalledTimes(1);
  });
  it('rejects stale schemas, app-only tools, name collisions and missing tools', async () => {
    for (const list of [
      [],
      [tool, tool],
      [{ ...tool, _meta: { ui: { visibility: ['app'] } } }],
      [{ ...tool, inputSchema: { type: 'object', required: ['new'] } }],
    ]) {
      client.catalog.mockResolvedValueOnce(list);
      await expect(service.callTool(input())).resolves.toMatchObject({ success: false });
    }
    expect(client.call).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledTimes(4);
  });
  it('does not dispatch after a cancellation during discovery or a failed handshake', async () => {
    const controller = new AbortController();
    client.catalog.mockImplementationOnce(async () => {
      controller.abort();
      return [tool];
    });
    await expect(
      service.callTool({ ...input(), dispatch: { signal: controller.signal } }),
    ).rejects.toThrow();
    client.init.mockRejectedValueOnce(new Error('rejected handshake'));
    await expect(service.callTool(input())).rejects.toThrow('rejected handshake');
    expect(client.call).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledTimes(2);
  });
  it('bounds result bytes and strips private metadata nested in resources', () => {
    expect(
      publicToolResult({ content: [{ type: 'text', text: 'x'.repeat(2 ** 20) }] }).isError,
    ).toBe(true);
    const resource = {
      type: 'resource' as const,
      resource: { uri: 'file:///public', text: 'ok', _meta: { hidden: true } },
    };
    expect(publicToolResult({ content: [resource] }).content).toEqual([
      { type: 'resource', resource: { uri: 'file:///public', text: 'ok' } },
    ]);
  });
});
