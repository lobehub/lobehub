// @vitest-environment node
import { createServer } from 'node:http';

import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { createStandaloneServer } from '../standaloneServer';
import { attachSocketTunnel } from './socketTunnel';

const cleanups: Array<() => unknown> = [];

const start = async (app: Hono) => {
  const instance = createStandaloneServer(app, {
    host: '127.0.0.1',
    keepAliveTimeoutMs: 65_000,
    logger: { error: () => {}, info: () => {} },
    port: 0,
    shutdownTimeoutMs: 2000,
    socketTunnel: true,
  });
  await instance.listen();
  cleanups.push(instance.close);
  const { port } = instance.server.address() as { port: number };
  return { ...instance, host: `127.0.0.1:${port}` };
};

const open = async (host: string, headers: Record<string, string> = {}, path = '/trpc/ws') => {
  const socket = new WebSocket(`ws://${host}${path}`, {
    headers: { origin: `http://${host}`, ...headers },
  });
  cleanups.push(() => socket.terminate());
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const frames: any[] = [];
  socket.on('message', (data) => frames.push(JSON.parse(data.toString())));
  return { frames, send: (frame: object) => socket.send(JSON.stringify(frame)), socket };
};

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('socketTunnel', () => {
  it('answers a fast query while a slower one sent before it is still running', async () => {
    let finishSlow = () => {};
    const app = new Hono()
      .get('/trpc/lambda/slow', async (c) => {
        await new Promise<void>((resolve) => (finishSlow = resolve));
        return c.json('slow');
      })
      .get('/trpc/lambda/fast', (c) => c.json('fast'));
    const { host } = await start(app);
    const { frames, send } = await open(host);

    send({ id: 1, url: '/trpc/lambda/slow' });
    send({ id: 2, url: '/trpc/lambda/fast' });

    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0]).toMatchObject({ body: '"fast"', id: 2, status: 200 });
    finishSlow();
    await vi.waitFor(() => expect(frames[1]).toMatchObject({ body: '"slow"', id: 1 }));
  });

  it('uses the headers of each call but never its cookie or forwarded address', async () => {
    const app = new Hono().get('/trpc/lambda/headers', (c) =>
      c.json({
        cookie: c.req.header('cookie'),
        ip: c.req.header('x-forwarded-for'),
        workspace: c.req.header('x-workspace-id'),
      }),
    );
    const { host } = await start(app);
    const { frames, send } = await open(host, {
      'cookie': 'session=me',
      'x-forwarded-for': '1.1.1.1',
    });

    const forged = { 'Cookie': 'session=other', 'X-Forwarded-For': '9.9.9.9' };
    send({ headers: { ...forged, 'X-Workspace-Id': 'ws_a' }, id: 1, url: '/trpc/lambda/headers' });
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    send({ headers: { 'X-Workspace-Id': 'ws_b' }, id: 2, url: '/trpc/lambda/headers' });
    await vi.waitFor(() => expect(frames).toHaveLength(2));

    const trusted = { cookie: 'session=me', ip: '1.1.1.1' };
    expect(JSON.parse(frames[0].body)).toEqual({ ...trusted, workspace: 'ws_a' });
    expect(JSON.parse(frames[1].body)).toEqual({ ...trusted, workspace: 'ws_b' });
  });

  it.each([
    '/api/secret',
    '/trpc/lambda/../../api/secret',
    'http://example.com/trpc/lambda/x',
    '/trpc/lambda/healthcheck,healthcheck?batch=1',
  ])('closes the connection instead of reaching %s', async (url) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = vi.fn((c: any) => c.json('secret'));
    const { host } = await start(new Hono().all('*', handler));
    const { send, socket } = await open(host);

    send({ id: 1, url });

    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(log).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('refuses a handshake from another site, without an origin, or on another path', async () => {
    const { host } = await start(new Hono());

    await expect(open(host, { origin: 'https://evil.example' })).rejects.toThrow('403');
    await expect(open(host, { origin: 'null' })).rejects.toThrow('403');
    await expect(open(host, {}, '/trpc/other')).rejects.toThrow('404');
  });

  it.each([{ 'bad name': 'x' }, { 'x-value': 'line\nbreak' }])(
    'closes the connection on the malformed headers %j without logging',
    async (headers) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const handler = vi.fn((c: any) => c.json('ok'));
      const { host } = await start(new Hono().all('*', handler));
      const { send, socket } = await open(host);

      send({ headers, id: 1, url: '/trpc/lambda/x' });

      await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
      expect(log).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it('stops a subscription and closes the connection that asked for it', async () => {
    const aborted = vi.fn();
    const stopped = vi.fn();
    const app = new Hono().get('/trpc/lambda/watch', (c) => {
      c.req.raw.signal.addEventListener('abort', aborted);
      return new Response(new ReadableStream({ cancel: stopped }), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const { host } = await start(app);
    const { send, socket } = await open(host);

    send({ id: 1, url: '/trpc/lambda/watch' });

    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(aborted).toHaveBeenCalled();
    expect(stopped).toHaveBeenCalled();
  });

  it('cuts off a client that keeps asking without reading the answers', async () => {
    const app = new Hono().get('/trpc/lambda/large', (c) => c.json('x'.repeat(4 * 1024 * 1024)));
    const { host, server } = await start(app);
    const closed = vi.fn();
    server.on('connection', (connection) => connection.on('close', closed));
    const { send, socket } = await open(host);

    socket.pause();
    for (let id = 1; id <= 20; id++) send({ id, url: '/trpc/lambda/large' });

    await vi.waitFor(() => expect(closed).toHaveBeenCalled(), 4000);
  });

  it('leaves an answer larger than the queue to HTTP and keeps the connection', async () => {
    const app = new Hono()
      .get('/trpc/lambda/huge', (c) => c.json('x'.repeat(17 * 1024 * 1024)))
      .get('/trpc/lambda/small', (c) => c.json('small'));
    const { host } = await start(app);
    const { frames, send } = await open(host);

    send({ id: 1, url: '/trpc/lambda/huge' });
    await vi.waitFor(() => expect(frames).toEqual([{ id: 1 }]));
    send({ id: 2, url: '/trpc/lambda/small' });
    await vi.waitFor(() => expect(frames[1]).toMatchObject({ body: '"small"', id: 2 }));
  });

  it('refuses connections over the limit and accepts again once one closes', async () => {
    const server = createServer();
    attachSocketTunnel(server, new Hono(), {
      maxConnections: 1,
      toRequest: (request) => new Request(`http://${request.headers.host}/`),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => server.close());
    const host = `127.0.0.1:${(server.address() as { port: number }).port}`;

    const { socket } = await open(host);
    await expect(open(host)).rejects.toThrow('503');

    socket.close();
    await vi.waitFor(async () => expect((await open(host)).socket.readyState).toBe(WebSocket.OPEN));
  });

  it('aborts a call the browser cancelled', async () => {
    const aborted = vi.fn();
    const app = new Hono().get('/trpc/lambda/slow', async (c) => {
      await new Promise<void>((resolve) =>
        c.req.raw.signal.addEventListener('abort', () => {
          aborted();
          resolve();
        }),
      );
      return c.json(null);
    });
    const { host } = await start(app);
    const { send } = await open(host);

    send({ id: 1, url: '/trpc/lambda/slow' });
    send({ cancel: 1 });

    await vi.waitFor(() => expect(aborted).toHaveBeenCalled());
  });

  it('finishes running calls on shutdown and then lets the server close', async () => {
    let finish = () => {};
    const app = new Hono().get('/trpc/lambda/slow', async (c) => {
      await new Promise<void>((resolve) => (finish = resolve));
      return c.json('done');
    });
    const { close, host } = await start(app);
    const idle = await open(host);
    const busy = await open(host);
    busy.send({ id: 1, url: '/trpc/lambda/slow' });
    const reached = finish;
    await vi.waitFor(() => expect(finish).not.toBe(reached));

    const closing = close();
    await vi.waitFor(() => expect(idle.socket.readyState).toBe(WebSocket.CLOSED));
    expect(busy.socket.readyState).toBe(WebSocket.OPEN);
    finish();

    await expect(closing).resolves.toBe('closed');
    expect(busy.frames[0]).toMatchObject({ body: '"done"', id: 1 });
  });
});
