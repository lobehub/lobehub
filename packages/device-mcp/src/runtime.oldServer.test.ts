import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeviceMcpRuntime } from './runtime';

/**
 * Calls from a LobeHub server that sends none of the newer connection fields (`protocolVersion`,
 * `transport`) and no single-dispatch grant: what reaches the MCP server and what comes back.
 */
interface Received {
  accept?: string;
  authorization?: string;
  custom?: string;
  method: string;
  params?: unknown;
  verb: string;
}

const image = Buffer.from('frame').toString('base64');
const cleanups: Array<() => Promise<unknown>> = [];

const startRuntime = () => {
  const uploadMedia = vi.fn(async () => 'files/frame.png');
  const runtime = new DeviceMcpRuntime({
    clientName: 'old-server-device',
    getMediaUrl: async (key) => `https://files.test/${key}`,
    uploadMedia,
  });
  cleanups.push(() => runtime.dispose());
  return { runtime, uploadMedia };
};

/** An HTTP MCP server of the initialize era that writes down every request. */
const startHttpServer = async () => {
  const received: Received[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/moved') return void res.writeHead(307, { Location: '/mcp' }).end();
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { id, method = '', params } = raw ? JSON.parse(raw) : {};
    received.push({
      accept: req.headers.accept,
      authorization: req.headers.authorization,
      custom: req.headers['x-custom'] as string | undefined,
      method,
      params,
      verb: req.method!,
    });
    if (req.method !== 'POST') return void res.writeHead(405).end();
    if (id === undefined) return void res.writeHead(202).end();
    const result = {
      'initialize': {
        capabilities: { tools: {} },
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'old', version: '1' },
      },
      'tools/call': {
        content: [
          { text: 'taken', type: 'text' },
          { data: image, mimeType: 'image/png', type: 'image' },
        ],
        structuredContent: { answer: 42 },
      },
      'tools/list': { tools: [{ inputSchema: { type: 'object' }, name: 'shoot' }] },
    }[method as string];
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(
        JSON.stringify(
          result
            ? { id, jsonrpc: '2.0', result }
            : { error: { code: -32_601, message: 'Method not found' }, id, jsonrpc: '2.0' },
        ),
      );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { received, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` };
};

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('DeviceMcpRuntime for a server without the newer fields', () => {
  it('negotiates, calls and uploads over HTTP as before, on one pooled session', async () => {
    const { received, url } = await startHttpServer();
    const { runtime, uploadMedia } = startRuntime();
    const params = {
      auth: { token: 'secret', type: 'bearer' as const },
      headers: { 'x-custom': 'kept' },
      name: 'camera',
      type: 'http' as const,
      url,
    };

    const first = await runtime.runTool(params, 'shoot', '{"zoom":2}', { timeoutMs: 5000 });
    const second = await runtime.runTool(params, 'shoot', '{"zoom":2}');

    const posts = received.filter(({ verb }) => verb === 'POST');
    expect(posts.map(({ method }) => method)).toEqual([
      'server/discover',
      'initialize',
      'notifications/initialized',
      'tools/call',
      'tools/call',
    ]);
    expect(posts[1].params).toEqual({
      capabilities: {},
      clientInfo: { name: 'old-server-device', version: '1.0.0' },
      protocolVersion: '2025-11-25',
    });
    for (const { params: callParams } of posts.slice(3))
      expect(callParams).toEqual({ arguments: { zoom: 2 }, name: 'shoot' });
    for (const post of posts)
      expect(post).toMatchObject({
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer secret',
        custom: 'kept',
      });

    // The structured content stays in the state; the model's text does not repeat it.
    expect(first).toEqual({
      content: 'taken\n\n![](https://files.test/files/frame.png)',
      state: {
        content: [
          { text: 'taken', type: 'text' },
          { data: 'files/frame.png', mimeType: 'image/png', type: 'image' },
        ],
        images: [{ mediaType: 'image/png', url: 'https://files.test/files/frame.png' }],
        structuredContent: { answer: 42 },
      },
      success: true,
    });
    expect(second).toEqual(first);
    expect(uploadMedia).toHaveBeenCalledTimes(2);
    expect(uploadMedia).toHaveBeenLastCalledWith({
      base64: image,
      buffer: Buffer.from('frame'),
      filename: expect.stringMatching(/^[\da-f-]{36}\.png$/),
      hash: expect.stringMatching(/^[\da-f]{64}$/),
      mimeType: 'image/png',
      path: expect.stringMatching(/^mcp\/images\/\d{4}-\d{2}-\d{2}\/[\da-f-]{36}\.png$/),
    });
  });

  it('still follows a redirect within the origin of an HTTP server', async () => {
    const { received, url } = await startHttpServer();
    const { runtime } = startRuntime();

    const result = await runtime.runTool(
      { name: 'moved', type: 'http', url: new URL('/moved', url).href },
      'shoot',
      {},
    );

    expect(result.success).toBe(true);
    expect(received.some(({ method }) => method === 'tools/call')).toBe(true);
  });

  it('initializes a stdio server directly and offers it no roots', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'device-mcp-old-server-'));
    cleanups.push(() => rm(dir, { force: true, recursive: true }));
    const trace = path.join(dir, 'wire');
    const { runtime } = startRuntime();
    const params = {
      args: [
        fileURLToPath(
          new URL('../../../src/libs/mcp/__tests__/fixtures/legacyStdio.mjs', import.meta.url),
        ),
        trace,
      ],
      command: process.execPath,
      name: 'local',
      type: 'stdio' as const,
    };

    const first = await runtime.runTool(params, 'echo', '{}', { timeoutMs: 5000 });
    await runtime.runTool(params, 'echo', '{}');
    await runtime.dispose();

    const lines = (await readFile(trace, 'utf8')).trim().split('\n');
    expect(lines.filter((line) => line === 'spawn')).toHaveLength(1);
    const messages = lines.filter((line) => line !== 'spawn').map((line) => JSON.parse(line));
    expect(messages.map(({ method }) => method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/call',
      'tools/call',
    ]);
    expect(messages[0].params).toEqual({
      capabilities: {},
      clientInfo: { name: 'old-server-device', version: '1.0.0' },
      protocolVersion: '2025-11-25',
    });
    expect(first).toEqual({
      content: 'Stdio MCP tool succeeded',
      state: { content: [{ text: 'Stdio MCP tool succeeded', type: 'text' }] },
      success: true,
    });
  });
});
