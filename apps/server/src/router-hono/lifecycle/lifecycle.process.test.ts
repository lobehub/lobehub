import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { Agent, createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { openInternalTls } from '@lobechat/proto/tls';
import { createTestCa, createTlsDir } from '@lobechat/proto/tls.testHelper';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fixture = fileURLToPath(new URL('fixtures/standalone-server.mts', import.meta.url));
const children = new Set<ChildProcess>();
afterEach(() => {
  for (const child of children) child.kill('SIGKILL');
  children.clear();
});

async function launch({
  drainDelayMs = 500,
  mode = '',
  port = 0,
  timeoutMs = 20_000,
  tlsDir = '',
} = {}) {
  const child = fork(fixture, [String(drainDelayMs), String(timeoutMs), String(port), mode], {
    env: { ...process.env, INTERNAL_TLS_DIR: tlsDir },
    execArgv: ['--import', 'tsx', '--no-warnings'],
    silent: true,
  });
  children.add(child);
  let output = '';
  child.stdout!.on('data', (chunk) => (output += chunk));
  child.stderr!.on('data', (chunk) => (output += chunk));
  const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
  const [{ applicationPort, internalPort, internalTlsPort, managementPort }] = (await Promise.race([
    once(child, 'message'),
    exited.then(([code, signal]) => {
      throw new Error(`fixture exited before listening: ${code ?? signal}\n${output}`);
    }),
  ])) as [Record<`${'application' | 'internal' | 'internalTls' | 'management'}Port`, number>];

  const probe = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${managementPort}${path}`);
    return { body: await response.text(), status: response.status };
  };
  /** A request on a fresh connection; rejects when the connection is refused. */
  const get = (path: string, port = applicationPort, agent: Agent | false = false) =>
    new Promise<{ body: Promise<string>; connection?: string }>((resolve, reject) => {
      const req = httpRequest({ agent, path, port });
      req.on('error', reject);
      req.on('response', (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        const ended = once(res, 'end').then(() => body);
        ended.catch(() => {});
        resolve({ body: ended, connection: res.headers.connection });
      });
      req.end();
    });
  return { child, exited, get, internalPort, internalTlsPort, output: () => output, probe };
}

describe('Kubernetes lifecycle in a real process', { timeout: 20_000 }, () => {
  it('drains a long stream across SIGTERM and exits 0 after it completes', async () => {
    const { child, exited, get, output, probe } = await launch({ drainDelayMs: 3000 });
    expect((await probe('/readyz')).status).toBe(200);
    const stream = await get('/stream');
    const subscription = await get('/webapi/document/events?documentId=doc');

    const signalledAt = Date.now();
    child.kill('SIGTERM');
    await vi.waitFor(async () =>
      expect(await probe('/readyz')).toEqual({ body: '{"status":"draining"}', status: 503 }),
    );
    expect((await probe('/livez')).status).toBe(200);
    expect((await probe('/startupz')).status).toBe(200);

    // During the drain delay new connections are still served, each told to reconnect.
    const late = await get('/late');
    expect(late.connection).toBe('close');
    expect(await late.body).toBe('ok');
    expect(Date.now() - signalledAt).toBeLessThan(3000);

    // A second signal does not cut the drain short.
    child.kill('SIGTERM');

    // After the delay the listener is closed and the subscription is cut, while the generation
    // stream is still open.
    await vi.waitFor(
      () => expect(get('/refused')).rejects.toMatchObject({ code: 'ECONNREFUSED' }),
      { timeout: 6000 },
    );
    expect(Date.now() - signalledAt).toBeGreaterThanOrEqual(3000);
    await expect(subscription.body).rejects.toThrow();
    await vi.waitFor(async () =>
      expect((await probe('/metrics')).body).toMatch(/lobehub_http_requests_in_flight 1\n/),
    );
    expect(child.exitCode).toBeNull();

    child.send('finish');
    expect(await stream.body).toBe('data: open\n\ndata: complete\n\n');
    expect(await exited).toEqual([0, null]);

    const log = output();
    const phases = [
      'SIGTERM received; draining',
      'SIGTERM received again; still draining 2 open request(s)',
      'stopped accepting new connections; 2 request(s) open',
      'closing 1 resumable subscription stream(s)',
      '0 requests open; finishing pending work before exit',
      '[fixture] pending after() work finished',
      'exited 0 after',
    ];
    const positions = phases.map((phase) => log.indexOf(phase));
    expect(
      positions.every((position) => position >= 0),
      log,
    ).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('does not close a connection whose client was told that it stays', async () => {
    const { child, exited, get } = await launch({ drainDelayMs: 2000 });
    const kept = new Agent({ keepAlive: true, maxSockets: 1 });
    const freed = vi.fn();
    kept.on('free', freed);
    const stream = await get('/stream', undefined, kept);
    expect(stream.connection).toBe('keep-alive');

    child.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 200));
    child.send('finish');
    await stream.body;
    await vi.waitFor(() => expect(freed).toHaveBeenCalled());
    // Time for the server to close it, which a client would only notice with its next request.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(Object.values(kept.freeSockets).flat()).toHaveLength(1);
    const next = await get('/next', undefined, kept);
    expect(next.connection).toBe('close');
    expect(await next.body).toBe('ok');
    expect(await exited).toEqual([0, null]);
  });

  it('answers internal calls on a port of their own until the last request is done', async () => {
    const { child, exited, get, internalPort } = await launch({ drainDelayMs: 100 });
    expect(await (await get('/', internalPort)).body).toBe('internal');
    expect(await (await get('/')).body).toBe('ok');
    const stream = await get('/stream');

    child.kill('SIGTERM');
    await vi.waitFor(() => expect(get('/refused')).rejects.toMatchObject({ code: 'ECONNREFUSED' }));
    // The open request may need an answer from a service that calls back.
    expect(await (await get('/', internalPort)).body).toBe('internal');

    child.send('finish');
    await stream.body;
    expect(await exited).toEqual([0, null]);
  });

  it('answers callers with a certificate just as long', async () => {
    const ca = await createTestCa();
    const { child, exited, get, internalPort, internalTlsPort } = await launch({
      drainDelayMs: 100,
      tlsDir: createTlsDir(await ca.production('lobehub'), ca),
    });
    const caller = openInternalTls(createTlsDir(await ca.production('oidc'), ca));
    const ask = async () => (await caller.fetch(`https://localhost:${internalTlsPort}/`)).text();
    expect(await ask()).toBe('caller oidc');
    expect(await (await get('/', internalPort)).body).toBe('internal');
    const stream = await get('/stream');

    child.kill('SIGTERM');
    await vi.waitFor(() => expect(get('/refused')).rejects.toMatchObject({ code: 'ECONNREFUSED' }));
    expect(await ask()).toBe('caller oidc');

    child.send('finish');
    await stream.body;
    expect(await exited).toEqual([0, null]);
    caller.close();
  });

  it('exits 0 after the drain delay when idle', async () => {
    const { child, exited } = await launch({ drainDelayMs: 200 });
    child.kill('SIGTERM');
    expect(await exited).toEqual([0, null]);
  });

  it('exits 1 at the shutdown timeout and logs the open requests', async () => {
    const { child, exited, get, output } = await launch({ drainDelayMs: 100, timeoutMs: 1000 });
    const stream = await get('/stream');

    child.kill('SIGTERM');

    expect(await exited).toEqual([1, null]);
    expect(output()).toContain(
      'shutdown timed out after 1000 ms with 1 request(s) still open and 1 after() task(s) unfinished; exiting 1 and abandoning them',
    );
    await expect(stream.body).rejects.toThrow();
  });
});

describe('Without a platform, in a real process', { timeout: 20_000 }, () => {
  it('keeps taking requests for a while after SIGTERM, on new and on kept connections', async () => {
    const { child, exited, get, internalPort } = await launch({
      mode: 'production',
      timeoutMs: 4000,
    });
    const kept = new Agent({ keepAlive: true, maxSockets: 1 });
    const keptInternal = new Agent({ keepAlive: true, maxSockets: 1 });
    expect(await (await get('/', undefined, kept)).body).toBe('ok');
    expect(await (await get('/', internalPort, keptInternal)).body).toBe('internal');
    const stream = await get('/stream');

    const signalledAt = Date.now();
    child.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (const agent of [kept, false] as const) {
      const late = await get('/late', undefined, agent);
      expect(late.connection).toBe('close');
      expect(await late.body).toBe('ok');
    }
    expect((await get('/keep-alive')).connection).toBe('close');
    const late = await get('/late', internalPort, keptInternal);
    expect(late.connection).toBe('close');
    expect(await late.body).toBe('internal');

    // Whoever stops the process may say so twice.
    child.kill('SIGTERM');
    await vi.waitFor(
      () => expect(get('/refused')).rejects.toMatchObject({ code: 'ECONNREFUSED' }),
      { timeout: 4000 },
    );
    expect(Date.now() - signalledAt).toBeGreaterThanOrEqual(2000);

    child.send('finish');
    expect(await stream.body).toBe('data: open\n\ndata: complete\n\n');
    expect(await exited).toEqual([0, null]);
  });

  it('exits 1 at the timeout, which includes the wait', async () => {
    const { child, exited, get, output } = await launch({ mode: 'production', timeoutMs: 1000 });
    const stream = await get('/stream');
    const signalledAt = Date.now();
    child.kill('SIGTERM');
    expect(await exited).toEqual([1, null]);
    expect(Date.now() - signalledAt).toBeLessThan(1900);
    expect(output()).toContain('Hono runtime shutdown timed out after 1000 ms');
    await expect(stream.body).rejects.toThrow();
  });

  it('ends at once when it is interrupted again later', async () => {
    const { child, exited, get } = await launch({ mode: 'production' });
    const stream = await get('/stream');
    // A terminal, and a parent that passes on what it got.
    child.kill('SIGINT');
    await new Promise((resolve) => setTimeout(resolve, 200));
    child.kill('SIGINT');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(child.exitCode).toBeNull();
    child.kill('SIGINT');
    expect(await exited).toEqual([1, null]);
    await expect(stream.body).rejects.toThrow();
  });

  it('does not wait in development', async () => {
    const { child, exited, get } = await launch({ mode: 'development' });
    const stream = await get('/stream');
    child.kill('SIGINT');
    await vi.waitFor(() => expect(get('/refused')).rejects.toMatchObject({ code: 'ECONNREFUSED' }));
    child.kill('SIGTERM');
    expect(await exited).toEqual([1, null]);
    await expect(stream.body).rejects.toThrow();
  });
});

describe('errors nothing caught, in a real process', { timeout: 20_000 }, () => {
  it.each([
    ['/uncaught', '[process] uncaughtException:', 'connection dropped'],
    ['/unhandled', '[process] unhandledRejection:', 'nobody awaited this'],
  ])('logs the one from %s and keeps serving', async (path, prefix, message) => {
    const { child, get, output } = await launch();
    const stream = await get('/stream');

    const failing = await get(path);
    await failing.body;
    await vi.waitFor(() => expect(output()).toContain(prefix));

    expect(output()).toContain(message);
    child.send('finish');
    expect(await stream.body).toBe('data: open\n\ndata: complete\n\n');
    expect(await (await get('/')).body).toBe('ok');
  });

  it('still exits when the port is already in use', async () => {
    const taken = createServer().listen(0, '127.0.0.1');
    await once(taken, 'listening');
    try {
      const { port } = taken.address() as AddressInfo;
      await expect(launch({ port })).rejects.toThrow(/exited before listening[\s\S]*EADDRINUSE/);
    } finally {
      taken.close();
    }
  });
});
