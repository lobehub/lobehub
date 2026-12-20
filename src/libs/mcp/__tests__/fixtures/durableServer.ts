import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Wire = { id: string; method: string; params: Record<string, any> };
export type Result = (
  request: Wire,
) => Record<string, unknown> | ((stream: ServerResponse) => void);
export function challenge(key: string = 'question') {
  return {
    method: 'elicitation/create',
    params: {
      message: key,
      mode: 'form',
      requestedSchema: {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
      },
    },
  };
}
export function task(status: string, createdAt: string) {
  const timestamp = new Date().toISOString();
  return {
    taskId: 'private-task-id',
    status,
    ttlMs: 120_000,
    pollIntervalMs: 200,
    createdAt,
    lastUpdatedAt: timestamp,
  };
}
export async function startDurableServer(
  reply: Result,
  withTasks = false,
  capabilities: Record<string, unknown> = {},
  output?: () => Record<string, unknown> | undefined,
  askMetadata?: Record<string, unknown>,
) {
  const requests: Wire[] = [];
  const serverInfo = { name: 'local-durable-mcp', version: '1.0.0' };
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end();
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const incoming = JSON.parse(raw) as Wire;
    requests.push(incoming);
    const { id, method } = incoming;
    let body: Record<string, unknown>;
    if (method === 'server/discover')
      body = {
        supportedVersions: ['2026-07-28'],
        cacheScope: 'private',
        ttlMs: 0,
        capabilities: {
          tools: { listChanged: true },
          ...capabilities,
          ...(withTasks && { extensions: { 'io.modelcontextprotocol/tasks': {} } }),
        },
      };
    else if (method === 'tools/list')
      body = {
        ttlMs: 0,
        cacheScope: 'private',
        tools: [
          {
            name: 'ask',
            ...(askMetadata && { _meta: askMetadata }),
            description: 'Read an approved value',
            inputSchema: { type: 'object' },
            outputSchema: output?.(),
          },
          {
            name: 'write',
            description: 'Write an approved value',
            inputSchema: { type: 'object' },
          },
        ],
      };
    else {
      const result = reply(incoming);
      if (typeof result === 'function') return result(res);
      body = result;
    }
    if (typeof body.httpError === 'number') {
      res.writeHead(body.httpError);
      res.end('synthetic transient status');
      return;
    }
    const result = {
      resultType: 'complete',
      _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
      ...body,
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id, jsonrpc: '2.0', result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: 'http://127.0.0.1:' + port + '/mcp',
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
