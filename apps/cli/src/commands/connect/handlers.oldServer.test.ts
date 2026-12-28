// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { GatewayClient } from '@lobechat/device-gateway-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';

import { WorkQueue } from '../../daemon/workQueue';
import { disposeDeviceMcp } from '../../device/mcp';
import { bindGatewayClientHandlers, type GatewayHandlerContext } from './handlers';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await disposeDeviceMcp();
});

/** A gateway and an MCP server of today, on one port, with a real client connected to them. */
const connectDevice = async (changes: Partial<GatewayHandlerContext> = {}) => {
  const seen: string[] = [];
  const frames: any[] = [];
  const host = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.method !== 'POST') return void res.writeHead(405).end();
    const { id, method } = JSON.parse(raw);
    seen.push(method);
    if (id === undefined) return void res.writeHead(202).end();
    const result = {
      'initialize': {
        capabilities: { tools: {} },
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'old', version: '1' },
      },
      'tools/call': { content: [{ text: 'done', type: 'text' }] },
    }[method as string];
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        id,
        jsonrpc: '2.0',
        ...(result ? { result } : { error: { code: -32_601, message: 'Method not found' } }),
      }),
    );
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const url = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;
  const gateway = new WebSocketServer({ server: host });
  let send!: (frame: object) => void;
  gateway.on('connection', (socket) => {
    send = (frame) => socket.send(JSON.stringify(frame));
    socket.on('message', (raw) => {
      const frame = JSON.parse(raw.toString());
      frames.push(frame);
      if (frame.type === 'auth') send({ type: 'auth_success' });
    });
  });
  const auth = { serverUrl: url, token: 'login', tokenType: 'apiKey' as const, userId: 'owner' };
  const client = new GatewayClient({
    autoReconnect: false,
    channel: 'cli',
    clientVersion: '1.2.3',
    deviceId: 'device',
    gatewayUrl: url,
    logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
    serverUrl: url,
    token: 'login',
    tokenType: 'apiKey',
    tunnel: false,
    userId: 'owner',
  });
  bindGatewayClientHandlers(client, {
    error: vi.fn(),
    getAuth: () => auth,
    getToolAuth: () => auth,
    info: vi.fn(),
    maintenance: { afterResponse: vi.fn() },
    recordRequest: vi.fn(),
    work: new WorkQueue({
      'agent run': () => 0,
      'shell': () => 0,
      'terminal': () => 0,
      'tunnel': () => 0,
    }),
    ...changes,
  } as unknown as GatewayHandlerContext);
  cleanups.push(async () => {
    await client.disconnect();
    for (const socket of gateway.clients) socket.terminate();
    gateway.close();
    host.closeAllConnections();
    await new Promise((resolve) => host.close(resolve));
  });
  const connected = once(client, 'connected');
  await client.connect();
  await connected;
  return { frames, seen, send, url };
};

const hello = (url: string) => ({
  clientVersion: '1.2.3',
  serverUrl: url,
  token: 'login',
  tokenType: 'apiKey',
  type: 'auth',
});

describe('lh connect with a gateway and server that send no newer fields', () => {
  // Today's gateway reads `capabilities.streaming` of this message and ignores any other key.
  it('logs in with the message they know, and adds nothing but the two MCP capabilities', async () => {
    const { frames, url } = await connectDevice();
    expect(frames).toEqual([
      { ...hello(url), capabilities: { loopMcpV1: true, toolCallCancelV1: true } },
    ]);
  });

  it.each([
    ['a managed device', { getToolAuth: () => undefined }],
    ['a Brain-only node', { brainOnly: true }],
    ['an external-only connection', { externalOnly: true }],
  ])('logs in %s with exactly the message they know', async (_, changes) => {
    const { frames, url } = await connectDevice(changes);
    expect(frames).toEqual([hello(url)]);
  });

  it('answers a tunneled MCP call with the frame they know', async () => {
    const { frames, seen, send, url } = await connectDevice();
    send({
      operationId: 'op_1',
      requestId: 'req',
      timeout: 5000,
      toolCall: {
        apiName: 'run',
        arguments: '{}',
        identifier: 'local-http',
        params: { name: 'local-http', type: 'http', url: `${url}/mcp` },
        type: 'mcp',
      },
      type: 'tool_call_request',
    });
    await vi.waitFor(() => expect(frames).toHaveLength(2), { timeout: 5000 });
    expect(frames[1]).toEqual({
      requestId: 'req',
      result: {
        content: 'done',
        executionTimeMs: expect.any(Number),
        state: { content: [{ text: 'done', type: 'text' }] },
        success: true,
      },
      type: 'tool_call_response',
    });
    expect(seen).toEqual([
      'server/discover',
      'initialize',
      'notifications/initialized',
      'tools/call',
    ]);
  });
});
