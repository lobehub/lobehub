import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { startDurableServer, type Wire } from '@/libs/mcp/__tests__/fixtures/durableServer';
import { expandResource, type McpInspection } from '@/libs/mcp/protocol';

import { MCPService } from './index';

const owner = { userId: 'fixture-owner' };
const template = 'doc://books/by-id/{id}';
const fixed = 'doc://books/one';
const catalog = {
  prompts: { listChanged: true },
  resources: { listChanged: true, subscribe: true },
  completions: {},
};
const page = { ttlMs: 0, cacheScope: 'private' };
function data(method: string, params: Record<string, unknown>) {
  switch (method) {
    case 'resources/list': {
      return {
        ...page,
        resources: [
          { uri: fixed, name: 'one' },
          { uri: 'ui://private/view', name: 'do not expose' },
        ],
      };
    }
    case 'resources/templates/list': {
      return { ...page, resourceTemplates: [{ name: 'item', uriTemplate: template }] };
    }
    case 'resources/read': {
      return {
        ...page,
        contents: [{ uri: params.uri, text: 'item', _meta: { token: 'omitted' } }],
      };
    }
    case 'prompts/list': {
      return {
        ...page,
        prompts: [{ name: 'explain', arguments: [{ name: 'subject', required: true }] }],
      };
    }
    case 'prompts/get': {
      return {
        messages: [
          {
            role: 'assistant',
            content: { type: 'text', text: 'untrusted content', _meta: { token: 'omitted' } },
          },
        ],
      };
    }
    case 'completion/complete': {
      return { completion: { values: ['one'] } };
    }
    default: {
      return {};
    }
  }
}
let fixture: { url: string; requests: Wire[]; close: () => Promise<void> };
const service = new MCPService();
vi.mock('@/libs/mcp/ssrf', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mcpSsrfSafeFetch: async (url: string | URL, init: RequestInit) => {
    if (new URL(url).origin !== new URL(fixture.url).origin) throw new Error('Local fixtures only');
    return fetch(url, init);
  },
}));
const run = (query: McpInspection) =>
  service.inspect(
    {
      name: 'fixture',
      type: 'http',
      protocolVersion: '2026-07-28',
      url: fixture.url,
    },
    query,
    owner,
  );

afterEach(async () => {
  await fixture?.close();
});

describe('authorized MCP resources and prompts', () => {
  it('closes an HTTP listen stream even if its acknowledgement never arrives', async () => {
    const closed = Promise.withResolvers<void>();
    fixture = await startDurableServer(
      ({ method, params }) => {
        if (method !== 'subscriptions/listen') return data(method, params);
        return (stream) => {
          stream.on('close', () => closed.resolve());
          stream.writeHead(200, { 'Content-Type': 'text/event-stream' });
          stream.write(': waiting for an acknowledgement\n\n');
        };
      },
      false,
      catalog,
    );
    await expect(
      run({ kind: 'watch', resource: { uri: fixed }, timeoutMs: 500 }),
    ).resolves.toMatchObject({
      invalidated: true,
      reason: 'expired',
    });
    expect(fixture.requests.filter(({ method }) => method === 'subscriptions/listen')).toHaveLength(
      1,
    );
    await closed.promise;
  });

  it('re-lists before a template read, projects only the named resource and drops roles and provider metadata', async () => {
    fixture = await startDurableServer(
      ({ method, params }) => data(method, params),
      false,
      catalog,
    );
    const result = await run({ kind: 'catalog' });
    expect(result).toMatchObject({
      kind: 'catalog',
      session: {
        protocol: '2026-07-28',
        features: {
          prompts: { status: 'supported' },
          sampling: { status: 'disabledByPolicy' },
          roots: { status: 'disabledByPolicy' },
        },
      },
      resources: [{ uri: fixed }],
      templates: [{ uriTemplate: template }],
    });
    const resource = await run({
      kind: 'resource',
      resource: { uriTemplate: template, values: { id: 'two words' } },
    });
    expect(resource).toMatchObject({
      contents: [{ text: 'item', uri: 'doc://books/by-id/two%20words' }],
    });
    expect(JSON.stringify(resource)).not.toContain('omitted');
    expect(fixture.requests.filter((r) => r.method === 'resources/templates/list')).toHaveLength(2);
    const prompt = await run({ kind: 'prompt', name: 'explain', arguments: { subject: 'local' } });
    expect(prompt).toEqual({
      kind: 'prompt',
      source: { identifier: 'fixture', trust: 'content' },
      text: ['untrusted content'],
    });
    await expect(
      run({
        kind: 'complete',
        ref: { type: 'ref/prompt', name: 'explain' },
        argument: { name: 'subject', value: 'o' },
      }),
    ).resolves.toMatchObject({ values: ['one'] });
    await expect(
      run({
        kind: 'complete',
        ref: { type: 'ref/resource', uri: template },
        argument: { name: 'id', value: 'o' },
      }),
    ).resolves.toMatchObject({ values: ['one'] });
  });
  it('refuses out-of-scope URIs, undeclared arguments and redirects in the returned content', async () => {
    fixture = await startDurableServer(
      ({ method, params }) =>
        method === 'resources/read'
          ? { ...page, contents: [{ uri: 'doc://other/one', text: 'omitted' }] }
          : data(method, params),
      false,
      catalog,
    );
    for (const id of ['..', '../x', '%2e%2e', '%2fsecret', '%252f', '?target', 'x\\y', 'a#b'])
      expect(() => expandResource(template, { id })).toThrow();
    expect(() => expandResource('doc://{id}/one', { id: 'other' })).toThrow();
    const invalid: McpInspection[] = [
      { kind: 'resource', resource: { uri: 'doc://books/unknown' } },
      { kind: 'resource', resource: { uri: 'ui://private/view' } },
      { kind: 'resource', resource: { uriTemplate: 'doc://other/{id}', values: { id: 'x' } } },
      { kind: 'prompt', name: 'explain', arguments: {} },
      { kind: 'prompt', name: 'explain', arguments: { subject: 'test', role: 'system' } },
      {
        kind: 'complete',
        ref: { type: 'ref/prompt', name: 'explain' },
        argument: { name: 'hidden', value: 'x' },
      },
    ];
    for (const query of invalid) await expect(run(query)).rejects.toThrow();
    expect(
      fixture.requests.some((r) =>
        ['prompts/get', 'completion/complete', 'resources/read'].includes(r.method),
      ),
    ).toBe(false);
    await expect(run({ kind: 'resource', resource: { uri: fixed } })).rejects.toThrow('outside');
  });
});

async function legacyServer(mode: 'normal' | 'redirect' | 'other') {
  let stream: ServerResponse | undefined;
  const requests: Wire[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      if (mode === 'redirect') {
        res.writeHead(307, { Location: '/unexpected' });
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
      });
      stream = res;
      res.write(
        'event: endpoint\ndata: ' +
          (mode === 'other' ? 'http://127.0.0.1:1/other' : '/messages') +
          '\n\n',
      );
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body) as Wire;
    requests.push(msg);
    res.writeHead(202);
    res.end();
    if (msg.id == null) return;
    const send = (value: object) =>
      stream?.write(
        'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n\n',
      );
    send({
      id: msg.id,
      result:
        msg.method === 'initialize'
          ? {
              protocolVersion: '2025-11-25',
              serverInfo: { name: 'legacy', version: '1' },
              capabilities: catalog,
            }
          : data(msg.method, msg.params),
    });
    if (msg.method === 'resources/subscribe') {
      send({ method: 'notifications/resources/updated', params: { uri: 'doc://other/one' } });
      send({ method: 'notifications/resources/updated', params: { uri: fixed } });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: 'http://127.0.0.1:' + port + '/events',
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        stream?.end();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
const bridge = () => ({
  name: 'fixture',
  type: 'http' as const,
  url: fixture.url,
  transport: 'sse' as const,
});
describe('opt-in legacy SSE bridge', () => {
  it('opens one legacy session for a bounded authorized watch and releases it', async () => {
    fixture = await legacyServer('normal');
    await expect(
      service.inspect(
        bridge(),
        { kind: 'watch', resource: { uri: fixed }, timeoutMs: 2000 },
        owner,
      ),
    ).resolves.toMatchObject({ invalidated: true, reason: 'changed' });
    expect(fixture.requests.map((item) => item.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'resources/list',
      'resources/subscribe',
      'resources/unsubscribe',
    ]);
  });
  it.each(['redirect', 'other'] as const)(
    'rejects %s without replay or a credential-bearing POST',
    async (mode) => {
      fixture = await legacyServer(mode);
      await expect(
        service.inspect({ ...bridge(), protocolVersion: '2026-07-28' }, { kind: 'catalog' }, owner),
      ).rejects.toThrow('legacy');
      await expect(
        service.inspect(bridge(), { kind: 'catalog' }, owner, AbortSignal.timeout(2500)),
      ).rejects.toThrow();
      expect(fixture.requests).toEqual([]);
    },
  );
});
