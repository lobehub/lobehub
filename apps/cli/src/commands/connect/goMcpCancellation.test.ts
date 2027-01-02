// @vitest-environment node
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GatewayClient, type ToolCallRequestMessage } from '@lobechat/device-gateway-client';
import { describe, expect, it, vi } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

import { WorkQueue } from '../../daemon/workQueue';
import { disposeDeviceMcp } from '../../device/mcp';
import { bindGatewayClientHandlers, type GatewayHandlerContext } from './handlers';

const schema = { type: 'object', properties: {} };
const request = (id: string): ToolCallRequestMessage => ({
  requestId: id,
  operationId: 'op_1798459200000_agt_a_tpc_local_go_0123456789abcdef',
  type: 'tool_call_request',
  timeout: 15000,
  completion: { toolCallId: 'call' },
  toolCall: {
    apiName: 'execute',
    identifier: 'lobe-device-mcp',
    type: 'tool',
    arguments: JSON.stringify({
      actionId: 'action',
      dispatchId: 'dispatch',
      proof: '1'.repeat(64),
    }),
  },
});

async function localCall(transport: 'sse' | 'streamable' = 'streamable', ledger?: string) {
  let stream: ServerResponse | undefined;
  const seen: string[] = [];
  const cancelled: unknown[] = [];
  const frames: Array<{
    type: string;
    requestId?: string;
    result?: { success?: boolean; state?: { completionWatch?: boolean } };
  }> = [];
  let closed = 0;
  let callId: unknown;
  const host = createServer(async (req, res) => {
    if (transport === 'sse' && req.method === 'GET' && req.url === '/mcp') {
      stream = res;
      res.once('close', () => {
        closed++;
      });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('event: endpoint\ndata: /mcp\n\n');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { id, method, params } = JSON.parse(raw);
    const send = (data: object) =>
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    if (req.url === '/api/agent-runtime/v1/device/mcp') {
      seen.push('redeem');
      if (seen.filter((k) => k === 'redeem').length !== 1) {
        res.writeHead(409).end();
        return;
      }
      send({
        apiName: 'write',
        expectedSchema: schema,
        arguments: '{}',
        params: ledger
          ? {
              type: 'stdio',
              protocolVersion: 'legacy',
              name: 'fixture',
              command: process.execPath,
              args: [
                fileURLToPath(new URL('./fixtures/goMcpCancellation.mjs', import.meta.url)),
                ledger,
              ],
            }
          : {
              name: 'fixture',
              type: 'http',
              protocolVersion: transport === 'sse' ? 'legacy' : '2026-07-28',
              transport,
              url: owner + '/mcp',
            },
      });
      return;
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    seen.push(method);
    if (method === 'notifications/cancelled') cancelled.push(params.requestId);
    if (id == null) {
      res.writeHead(202).end();
      return;
    }
    if (method === 'tools/call') {
      callId = id;
      if (stream) {
        res.writeHead(202).end();
        return;
      }
      res.once('close', () => {
        closed++;
      });
      return;
    }
    const result =
      method === 'server/discover'
        ? {
            capabilities: { tools: {} },
            supportedVersions: ['2026-07-28'],
            cacheScope: 'private',
            ttlMs: 0,
          }
        : { tools: [{ name: 'write', inputSchema: schema }], cacheScope: 'private', ttlMs: 0 };
    if (stream) {
      const reply =
        method === 'initialize'
          ? {
              capabilities: { tools: {} },
              serverInfo: { name: 'fixture', version: '1' },
              protocolVersion: '2025-11-25',
            }
          : result;
      res.writeHead(202).end();
      stream.write(
        'event: message\ndata: ' + JSON.stringify({ id, jsonrpc: '2.0', result: reply }) + '\n\n',
      );
      return;
    }
    send({
      id,
      jsonrpc: '2.0',
      result: {
        ...result,
        resultType: 'complete',
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'fixture', version: '1' } },
      },
    });
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const owner = 'http://127.0.0.1:' + (host.address() as AddressInfo).port;
  const gateway = new WebSocketServer({ server: host });
  let current!: WebSocket;
  gateway.on('connection', (ws) => {
    current = ws;
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'auth') ws.send(JSON.stringify({ type: 'auth_success' }));
      else frames.push(frame);
    });
  });
  const getAuth = () => ({
    serverUrl: owner,
    token: 'local',
    tokenType: 'apiKey',
    userId: 'owner',
  });
  const client = new GatewayClient({
    token: 'local',
    tokenType: 'apiKey',
    deviceId: 'device',
    userId: 'owner',
    serverUrl: owner,
    channel: 'cli',
    autoReconnect: false,
    tunnel: false,
    gatewayUrl: owner,
    logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
  });
  const done = vi.fn();
  const work = new WorkQueue({
    'agent run': () => 0,
    'shell': () => 0,
    'terminal': () => 0,
    'tunnel': () => 0,
  });
  const ctx = {
    getAuth,
    getToolAuth: getAuth,
    info: vi.fn(),
    error: vi.fn(),
    recordRequest: vi.fn(),
    work,
    activity: { begin: () => done },
  } as unknown as GatewayHandlerContext;
  bindGatewayClientHandlers(client, ctx, 'workspace');
  const connect = async () => {
    const ready = once(client, 'connected');
    await client.connect();
    await ready;
  };
  await connect();
  return {
    work,
    seen,
    frames,
    cancelled,
    get callId() {
      return callId;
    },
    get closed() {
      return closed;
    },
    get done() {
      return done.mock.calls.length;
    },
    send: (frame: object) => current.send(JSON.stringify(frame)),
    disconnect: async () => {
      await client.disconnect();
    },
    connect,
    close: async () => {
      await client.disconnect();
      await disposeDeviceMcp();
      for (const socket of gateway.clients) socket.terminate();
      gateway.close();
      host.closeAllConnections();
      await new Promise<void>((resolve) => host.close(() => resolve()));
    },
  };
}

describe('device MCP cancellation', () => {
  it('propagates cancel to the actual stdio tool and refuses a replay after reconnect', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mcp-cancel-'));
    const ledger = path.join(dir, 'ledger');
    const run = await localCall('streamable', ledger);
    try {
      const call = request('opaque-id');
      run.send(call);
      run.send(call);
      const events = async () => (await readFile(ledger, 'utf8')).trim().split('\n');
      await vi.waitFor(async () => expect(await events()).toHaveLength(1), { timeout: 5000 });
      const [start] = await events();
      expect(start).toMatch(/^started:.+$/);
      expect(run.work.running()).toEqual(['request']);
      expect(run.work.tryClose()).toBe(false);
      run.send({ type: 'tool_call_cancel', requestId: 'opaque-id' });
      await vi.waitFor(() => expect(run.done).toBe(2), { timeout: 2500 });
      expect(run.seen).toEqual(['redeem']);
      expect(run.work.running()).toEqual([]);
      expect(await events()).toEqual([start, start.replace('started:', 'cancelled:')]);
      await run.disconnect();
      await run.connect();
      run.send(call);
      await vi.waitFor(() => expect(run.done).toBe(3), { timeout: 1500 });
      expect(run.seen).toEqual(['redeem', 'redeem']);
      expect(run.work.tryClose()).toBe(true);
      expect(await events()).toHaveLength(2);
      // A slow start of the process may have announced a late result, never a result itself.
      expect(run.frames.filter((f) => !f.result?.state?.completionWatch)).toHaveLength(0);
    } finally {
      await run.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 15000);

  it.each(['dispatch', 'opaque-gateway-id', 'disconnect', 'pending', 'sse'])(
    'interrupts only the bound in-flight call: %s',
    async (mode) => {
      const run = await localCall(mode === 'sse' ? 'sse' : 'streamable');
      try {
        const requestId = mode === 'opaque-gateway-id' ? mode : 'dispatch';
        const original = request(requestId);
        run.send(original);
        await vi.waitFor(() => expect(run.seen).toContain('tools/call'), { timeout: 4000 });
        run.send({ type: 'tool_call_cancel', requestId: 'another' });
        if (mode === 'pending')
          await vi.waitFor(
            () => expect(run.frames.some((f) => f.result?.state?.completionWatch)).toBe(true),
            { timeout: 4500 },
          );
        expect(run.closed).toBe(0);
        if (mode === 'disconnect') {
          await run.disconnect();
          await run.connect();
        } else {
          run.send({ type: 'tool_call_cancel', requestId });
          run.send({ type: 'tool_call_cancel', requestId });
        }
        await vi.waitFor(() => expect(run.closed).toBe(1), { timeout: 1500 });
        await vi.waitFor(() => expect(run.done).toBe(1), { timeout: 1500 });
        if (mode === 'sse') expect(run.cancelled).toEqual([run.callId]);
        expect(run.frames.filter((f) => !f.result?.state?.completionWatch)).toHaveLength(0);
        expect(run.seen.filter((method) => method === 'tools/call')).toHaveLength(1);
        expect(run.seen.filter((method) => method === 'redeem')).toHaveLength(1);
      } finally {
        await run.close();
      }
    },
    15000,
  );
});
