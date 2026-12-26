import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import { DeviceMcpRuntime } from './runtime';

const tool = { name: 'write', inputSchema: { type: 'object', properties: {} } };
const info = { name: 'fixture', version: '1' };
async function localEndpoint(
  mode: 'sse' | 'streamable',
  fault?:
    | 'read'
    | 'destructive'
    | 'redirect'
    | 'disconnect'
    | 'visibility'
    | 'changed'
    | 'stall'
    | 'structured'
    | 'tooBig'
    | 'error'
    | 'inline',
) {
  const seen: string[] = [];
  const headers: string[] = [];
  let stream: ServerResponse | undefined;
  let signalReady!: () => void;
  const stalled = new Promise<void>((resolve) => {
    signalReady = resolve;
  });
  const server = createServer(async (req, res) => {
    headers.push(req.headers.authorization ?? '');
    if (req.url === '/elsewhere') {
      seen.push('redirect');
      res.writeHead(404).end();
      return;
    }
    if (fault === 'redirect') {
      res.writeHead(307, { Location: '/elsewhere' }).end();
      return;
    }
    if (req.method === 'GET') {
      if (mode !== 'sse') {
        res.writeHead(405).end();
        return;
      }
      stream = res;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('event: endpoint\ndata: /messages\n\n');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { id, method } = JSON.parse(raw);
    seen.push(method);
    if (id == null) {
      res.writeHead(202).end();
      return;
    }
    const capabilities = { tools: {} };
    let result: object;
    if (method === 'initialize')
      result = { capabilities, serverInfo: info, protocolVersion: '2025-11-25' };
    else if (method === 'server/discover')
      result = { capabilities, supportedVersions: ['2026-07-28'], cacheScope: 'private', ttlMs: 0 };
    else if (method === 'tools/list') {
      if (fault === 'stall') {
        signalReady();
        return;
      }
      result = {
        tools: [
          {
            ...tool,
            ...(fault === 'read' && { annotations: { readOnlyHint: true } }),
            ...(fault === 'destructive' && {
              annotations: { readOnlyHint: true, destructiveHint: true },
            }),
            ...(fault === 'visibility' && { _meta: { ui: { visibility: ['app'] } } }),
            ...(fault === 'changed' && { inputSchema: { type: 'object' } }),
          },
        ],
        cacheScope: 'private',
        ttlMs: 0,
      };
    } else {
      if (fault === 'disconnect') {
        res.destroy();
        stream?.destroy();
        return;
      }
      result =
        fault === 'structured'
          ? {
              content: [],
              structuredContent: { rows: [{ answer: 42, _meta: { secret: 'private' } }] },
            }
          : fault === 'inline'
            ? {
                content: [{ type: 'text', text: '{"value":1}', _meta: { token: 'private' } }],
                structuredContent: { value: 1 },
              }
            : fault === 'error'
              ? { content: [{ type: 'text', text: 'failed' }], isError: true }
              : {
                  content: [
                    {
                      type: 'text',
                      text: fault === 'tooBig' ? 'x'.repeat(1024 * 1024) : 'accepted',
                    },
                  ],
                };
    }
    const packet = JSON.stringify({
      jsonrpc: '2.0',
      id,
      result:
        mode === 'sse'
          ? result
          : {
              ...result,
              resultType: 'complete',
              _meta: { 'io.modelcontextprotocol/serverInfo': info },
            },
    });
    if (mode === 'sse') {
      res.writeHead(202).end();
      stream?.write('event: message\ndata: ' + packet + '\n\n');
    } else res.writeHead(200, { 'content-type': 'application/json' }).end(packet);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const runtime = new DeviceMcpRuntime({
    getMediaUrl: async (key) => key,
    uploadMedia: async () => undefined,
  });
  const abort = new AbortController();
  return {
    seen,
    headers,
    stalled,
    cancel: () => abort.abort(),
    close: async () => {
      await runtime.dispose();
      stream?.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    invoke: (requireReadOnly = false) =>
      runtime.runTool(
        {
          type: 'http',
          transport: mode,
          protocolVersion: mode === 'sse' ? 'legacy' : '2026-07-28',
          name: 'fixture',
          url: 'http://127.0.0.1:' + port + '/mcp',
          auth: { type: 'bearer', token: 'local-test' },
        },
        tool.name,
        {},
        {
          singleDispatch: {
            expectedSchema: tool.inputSchema,
            requireReadOnly,
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(3000)]),
          },
          timeoutMs: 2000,
        },
      ),
  };
}
describe.each(['sse', 'streamable'] as const)('durable device HTTP %s', (transport) => {
  it.each([undefined, 'destructive', 'read'] as const)(
    'verifies a fresh read-only declaration before auto dispatch (%s)',
    async (fault) => {
      const endpoint = await localEndpoint(transport, fault);
      try {
        if (fault === 'read')
          await expect(endpoint.invoke(true)).resolves.toMatchObject({ success: true });
        else
          await expect(endpoint.invoke(true)).rejects.toMatchObject({
            message: expect.stringContaining('unavailable'),
            reason: 'readOnly',
          });
        expect(endpoint.seen.filter((method) => method === 'tools/call')).toHaveLength(
          fault === 'read' ? 1 : 0,
        );
      } finally {
        await endpoint.close();
      }
    },
  );
  it('runs one authorized write in an isolated session', async () => {
    const endpoint = await localEndpoint(transport);
    try {
      expect(await endpoint.invoke()).toMatchObject({ success: true, content: 'accepted' });
      expect(endpoint.seen.filter((x) => x === 'tools/call')).toHaveLength(1);
      expect(endpoint.headers.every((value) => value === 'Bearer local-test')).toBe(true);
    } finally {
      await endpoint.close();
    }
  });
  it.each(['structured', 'inline', 'error', 'tooBig'] as const)(
    'returns a bounded model receipt for %s exactly once',
    async (fault) => {
      const endpoint = await localEndpoint(transport, fault);
      try {
        if (fault === 'tooBig') {
          await expect(endpoint.invoke()).rejects.toThrow('budget');
        } else {
          const response = await endpoint.invoke();
          expect(response.success).toBe(fault !== 'error');
          expect(response.content).toBe(
            fault === 'structured'
              ? '{"rows":[{"answer":42}]}'
              : fault === 'inline'
                ? '{"value":1}'
                : 'failed',
          );
          expect(JSON.stringify(response)).not.toContain('private');
        }
        expect(endpoint.seen.filter((method) => method === 'tools/call')).toHaveLength(1);
      } finally {
        await endpoint.close();
      }
    },
  );
  it.each(['redirect', 'visibility', 'changed', 'disconnect'] as const)(
    'stops on %s without sending a duplicate',
    async (fault) => {
      const endpoint = await localEndpoint(transport, fault);
      try {
        const rejected = expect(endpoint.invoke()).rejects;
        if (fault === 'changed') await rejected.toMatchObject({ reason: 'schema' });
        else if (fault === 'visibility') await rejected.toMatchObject({ reason: 'unavailable' });
        else await rejected.toThrow();
        expect(endpoint.seen).not.toContain('redirect');
        expect(endpoint.seen.filter((x) => x === 'tools/call')).toHaveLength(
          fault === 'disconnect' ? 1 : 0,
        );
      } finally {
        await endpoint.close();
      }
    },
  );
  it('interrupts a blocked discovery before the write', async () => {
    const endpoint = await localEndpoint(transport, 'stall');
    try {
      const pending = endpoint.invoke();
      await endpoint.stalled;
      endpoint.cancel();
      await expect(pending).rejects.toThrow();
      expect(endpoint.seen).not.toContain('tools/call');
    } finally {
      await endpoint.close();
    }
  });
});
