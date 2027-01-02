import { EventEmitter } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { afterResponse } from '../../utils/requestScope';
import {
  createKubernetesLifecycle,
  DEFAULT_SHUTDOWN_DRAIN_DELAY_MS,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  GO_SHUTDOWN_TIMEOUT_MS,
  type KubernetesLifecycle,
  type LifecycleOptions,
} from './lifecycle';

class FakeProcess extends EventEmitter {
  exitCode: number | undefined;
  exit = vi.fn((code: number) => {
    this.exitCode = code;
    this.emit('exit', code);
  });
}

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const logs = () => {
  const lines: string[] = [];
  const push = (line: string) => lines.push(line);
  return { lines, logger: { error: push, info: push, warn: push } };
};

/**
 * An application server: `/stream` and `/webapi/document/events` stream until `finish()`,
 * `/keep-alive` sets `Connection: keep-alive` itself as the SSE helpers do, anything else is `ok`.
 */
async function application() {
  const streams: ServerResponse[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/stream' || req.url?.startsWith('/webapi/document/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: open\n\n');
      streams.push(res);
      return;
    }
    if (req.url === '/keep-alive') res.setHeader('Connection', 'keep-alive');
    res.end('ok');
  });
  server.keepAliveTimeout = 60_000;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return {
    finish: () => {
      for (const stream of streams.splice(0)) stream.end('data: complete\n\n');
    },
    port,
    server,
    streams,
  };
}

/** Registers a stand-in for the server's cleanup, then starts the lifecycle the way standalone does. */
async function start(options: LifecycleOptions = {}) {
  const host = new FakeProcess();
  const serverCleanup = vi.fn();
  host.on('SIGTERM', serverCleanup);
  host.on('SIGINT', serverCleanup);
  const { lines, logger } = logs();
  const lifecycle: KubernetesLifecycle = await createKubernetesLifecycle({
    drainDelayMs: 50,
    env: {},
    host,
    logger,
    managementHost: '127.0.0.1',
    managementPort: 0,
    timeoutMs: 10_000,
    ...options,
  });
  cleanups.push(() => lifecycle.dispose());
  const probe = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${lifecycle.managementPort}${path}`);
    return { body: await response.text(), status: response.status };
  };
  return { host, lifecycle, lines, serverCleanup, probe };
}

/**
 * A keep-alive HTTP/1.1 request on a raw socket that the client never closes itself, so
 * `closedByServer` settles only when the server ends the connection.
 */
function get(port: number, path: string) {
  return new Promise<{
    closedByServer: Promise<string>;
    head: string;
    isOpen: () => boolean;
    received: () => string;
  }>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    let open = true;
    const closedByServer = new Promise<string>((settle) =>
      socket.once('close', () => {
        open = false;
        settle(data);
      }),
    );
    cleanups.push(() => socket.destroy());
    socket.setEncoding('utf8');
    socket.on('error', reject);
    socket.on('data', (chunk: string) => {
      data += chunk;
      const end = data.indexOf('\r\n\r\n');
      if (end !== -1) {
        resolve({
          closedByServer,
          head: data.slice(0, end),
          isOpen: () => open,
          received: () => data,
        });
      }
    });
    socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n`);
  });
}

describe('Kubernetes lifecycle probes', () => {
  it('reports starting until markStarted, then ready', async () => {
    const { lifecycle, probe } = await start();

    expect(await probe('/livez')).toEqual({ body: '{"status":"ok"}', status: 200 });
    expect(await probe('/startupz')).toEqual({ body: '{"status":"starting"}', status: 503 });
    expect(await probe('/readyz')).toEqual({ body: '{"status":"starting"}', status: 503 });

    lifecycle.markStarted();

    expect(await probe('/startupz')).toEqual({ body: '{"status":"ok"}', status: 200 });
    expect(await probe('/readyz')).toEqual({ body: '{"status":"ok"}', status: 200 });
    expect((await probe('/nope')).status).toBe(404);
  });

  it('has started, but is not ready, until what it waits for is there', async () => {
    let arrive = () => {};
    const readyWhen = vi.fn(() => new Promise<void>((resolve) => (arrive = resolve)));
    const { lifecycle, probe } = await start({ readyWhen });
    expect(readyWhen).not.toHaveBeenCalled();

    lifecycle.markStarted();
    lifecycle.markStarted();

    expect(readyWhen).toHaveBeenCalledTimes(1);
    expect((await probe('/livez')).status).toBe(200);
    expect((await probe('/startupz')).status).toBe(200);
    expect(await probe('/readyz')).toEqual({ body: '{"status":"waiting"}', status: 503 });

    arrive();
    await vi.waitFor(async () => expect((await probe('/readyz')).status).toBe(200));
  });

  it('never becomes ready when waiting fails, or once it drains', async () => {
    const failed = await start({ readyWhen: () => Promise.reject(new Error('no keys')) });
    failed.lifecycle.markStarted();
    await vi.waitFor(() => expect(failed.lines.join('\n')).toContain('no keys'));
    expect((await failed.probe('/readyz')).status).toBe(503);

    let arrive = () => {};
    const { host, lifecycle, probe } = await start({
      drainDelayMs: 5000,
      readyWhen: () => new Promise<void>((resolve) => (arrive = resolve)),
    });
    lifecycle.markStarted();
    host.emit('SIGTERM', 'SIGTERM');
    arrive();
    expect(await probe('/readyz')).toEqual({ body: '{"status":"draining"}', status: 503 });
  });

  it('counts open application responses but not probes', async () => {
    const app = await application();
    const { lifecycle, probe } = await start();
    lifecycle.markStarted();
    const gauge = async () =>
      /^lobehub_http_requests_in_flight (\S+)$/m.exec((await probe('/metrics')).body)?.[1];

    expect(await gauge()).toBe('0');
    const stream = await get(app.port, '/stream');
    await vi.waitFor(async () => expect(await gauge()).toBe('1'));

    app.finish();
    await vi.waitFor(() => expect(stream.received()).toContain('data: complete'));
    await vi.waitFor(async () => expect(await gauge()).toBe('0'));
  });

  it('refuses to start without a SIGTERM handler to drain with', async () => {
    await expect(
      createKubernetesLifecycle({
        env: {},
        host: new FakeProcess(),
        logger: logs().logger,
        managementHost: '127.0.0.1',
        managementPort: 0,
      }),
    ).rejects.toThrow('start this after the server installs its signal handlers');
  });
});

describe('Kubernetes lifecycle shutdown', () => {
  it('drains: readiness 503 at once, server cleanup only after the delay', async () => {
    const { host, lifecycle, lines, serverCleanup, probe } = await start({ drainDelayMs: 200 });
    lifecycle.markStarted();

    host.emit('SIGTERM', 'SIGTERM');

    expect(await probe('/readyz')).toEqual({ body: '{"status":"draining"}', status: 503 });
    expect((await probe('/livez')).status).toBe(200);
    expect((await probe('/startupz')).status).toBe(200);
    expect(serverCleanup).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(serverCleanup).toHaveBeenCalledWith('SIGTERM'), {
      timeout: 1000,
    });
    expect(serverCleanup).toHaveBeenCalledOnce();
    expect(lines.join('\n')).toMatch(/SIGTERM received; draining/);
    expect(lines.join('\n')).toMatch(/stopped accepting new connections; 0 request\(s\) open/);
  });

  it('logs a second signal and keeps draining', async () => {
    const { host, lines, serverCleanup } = await start({ drainDelayMs: 100 });

    host.emit('SIGTERM', 'SIGTERM');
    host.emit('SIGINT', 'SIGINT');
    host.emit('SIGTERM', 'SIGTERM');

    expect(lines.filter((line) => line.includes('received again'))).toHaveLength(2);
    expect(serverCleanup).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(serverCleanup).toHaveBeenCalledOnce());
    expect(serverCleanup).toHaveBeenCalledWith('SIGTERM');
    expect(host.exit).not.toHaveBeenCalled();
  });

  it('tells clients once draining that a connection ends, and closes no other', async () => {
    const app = await application();
    const { host, serverCleanup } = await start({ drainDelayMs: 1000 });

    // Before the signal the server keeps connections alive.
    const before = await get(app.port, '/before');
    expect(before.head).toMatch(/connection: keep-alive/i);
    const stream = await get(app.port, '/stream');
    expect(stream.head).toMatch(/connection: keep-alive/i);
    await sleep(100);
    expect(before.isOpen()).toBe(true);

    host.emit('SIGTERM', 'SIGTERM');

    // A request that starts while draining is still served, on its last use of the connection.
    const late = await get(app.port, '/late');
    expect(late.head).toMatch(/connection: close/i);
    expect(await late.closedByServer).toMatch(/\r\n\r\nok$/);

    // Their clients heard that they stay, and may be sending the next request.
    const explicit = await get(app.port, '/keep-alive');
    expect(explicit.head).toMatch(/connection: keep-alive/i);
    app.finish();
    await sleep(200);
    expect(serverCleanup).not.toHaveBeenCalled();
    expect(stream.isOpen()).toBe(true);
    expect(explicit.isOpen()).toBe(true);

    // Later there is no next request.
    const last = await get(app.port, '/stream');
    await vi.waitFor(() => expect(serverCleanup).toHaveBeenCalled(), { timeout: 2000 });
    app.finish();
    expect(await last.closedByServer).toContain('data: complete');
  });

  it('closes resumable subscription streams when it stops accepting', async () => {
    const app = await application();
    const { host, lines, serverCleanup } = await start({ drainDelayMs: 100 });
    const subscription = await get(app.port, '/webapi/document/events?documentId=doc');
    const stream = await get(app.port, '/stream');

    host.emit('SIGTERM', 'SIGTERM');
    await sleep(50);
    expect(subscription.isOpen()).toBe(true);

    await subscription.closedByServer;
    expect(serverCleanup).toHaveBeenCalledOnce();
    expect(lines.join('\n')).toContain('closing 1 resumable subscription stream(s)');
    // Generation streams are left to finish.
    expect(stream.isOpen()).toBe(true);
  });

  it('turns the clean exit of the server cleanup into exit code 0', async () => {
    const { host, lines, serverCleanup } = await start({ drainDelayMs: 0 });
    serverCleanup.mockImplementation(() => host.exit(143));

    host.emit('SIGTERM', 'SIGTERM');

    await vi.waitFor(() => expect(host.exit).toHaveBeenCalledWith(143));
    expect(host.exitCode).toBe(0);
    expect(lines.at(-1)).toMatch(/exited 0 after \d+ ms of shutdown/);
  });

  it('counts unfinished after() tasks when it stops accepting and when the watchdog fires', async () => {
    const work = Promise.withResolvers<void>();
    cleanups.push(() => work.resolve());
    const { host, lines } = await start({ drainDelayMs: 0, timeoutMs: 150 });
    afterResponse(work.promise);

    host.emit('SIGTERM', 'SIGTERM');

    await vi.waitFor(() => expect(host.exit).toHaveBeenCalledWith(1), { timeout: 1000 });
    const log = lines.join('\n');
    expect(log).toMatch(
      /stopped accepting new connections; 0 request\(s\) open, 1 after\(\) task\(s\) pending/,
    );
    expect(log).toMatch(
      /shutdown timed out after 150 ms with 0 request\(s\) still open and 1 after\(\) task\(s\) unfinished; exiting 1 and abandoning them/,
    );
  });

  it('fires the watchdog with the open count and exits 1', async () => {
    const app = await application();
    const { host, lines } = await start({ drainDelayMs: 0, timeoutMs: 150 });
    await get(app.port, '/stream');

    host.emit('SIGTERM', 'SIGTERM');

    await vi.waitFor(() => expect(host.exit).toHaveBeenCalledWith(1), { timeout: 1000 });
    expect(host.exitCode).toBe(1);
    expect(lines.join('\n')).toMatch(
      /shutdown timed out after 150 ms with 1 request\(s\) still open and 0 after\(\) task\(s\) unfinished; exiting 1/,
    );
  });
});

describe('Kubernetes lifecycle configuration', () => {
  it('reads the drain delay and timeout from the environment', async () => {
    const { host, lines, serverCleanup } = await start({
      drainDelayMs: undefined,
      env: { SHUTDOWN_DRAIN_DELAY_MS: '0', SHUTDOWN_TIMEOUT_MS: '120' },
      timeoutMs: undefined,
    });

    host.emit('SIGTERM', 'SIGTERM');

    expect(lines.join('\n')).toMatch(/accepting new requests for 0 ms.*forced exit in 120 ms/);
    await vi.waitFor(() => expect(serverCleanup).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(host.exit).toHaveBeenCalledWith(1));
  });

  it('falls back to the defaults for missing or invalid values', async () => {
    const { host, lines } = await start({
      drainDelayMs: undefined,
      env: { SHUTDOWN_DRAIN_DELAY_MS: '-1', SHUTDOWN_TIMEOUT_MS: '0' },
      timeoutMs: undefined,
    });

    host.emit('SIGTERM', 'SIGTERM');

    expect(lines.join('\n')).toContain('ignoring invalid SHUTDOWN_DRAIN_DELAY_MS="-1"');
    expect(lines.join('\n')).toContain('ignoring invalid SHUTDOWN_TIMEOUT_MS="0"');
    expect(lines.join('\n')).toContain(
      `accepting new requests for ${DEFAULT_SHUTDOWN_DRAIN_DELAY_MS} ms`,
    );
    expect(lines.join('\n')).toContain(`forced exit in ${DEFAULT_SHUTDOWN_TIMEOUT_MS} ms`);
  });

  it('waits for the tools of the Go engine where it is deployed', async () => {
    const { host, lines } = await start({
      env: { AGENT_RUNTIME_WORKER_URL: 'http://localhost:8002' },
      timeoutMs: undefined,
    });

    host.emit('SIGTERM', 'SIGTERM');

    expect(lines.join('\n')).toContain(`forced exit in ${GO_SHUTDOWN_TIMEOUT_MS} ms`);
  });

  it('rejects durations setTimeout cannot represent', async () => {
    const { lines } = await start({
      drainDelayMs: undefined,
      env: { SHUTDOWN_TIMEOUT_MS: '2147483648' },
      timeoutMs: undefined,
    });

    expect(lines.join('\n')).toContain('ignoring invalid SHUTDOWN_TIMEOUT_MS="2147483648"');
  });

  it('falls back to the defaults when the delay is not shorter than the timeout', async () => {
    const { host, lines, serverCleanup } = await start({
      drainDelayMs: undefined,
      env: { SHUTDOWN_DRAIN_DELAY_MS: '5000', SHUTDOWN_TIMEOUT_MS: '5000' },
      timeoutMs: undefined,
    });

    host.emit('SIGTERM', 'SIGTERM');

    expect(lines.join('\n')).toContain('is not shorter than the shutdown timeout');
    expect(lines.join('\n')).toContain(`forced exit in ${DEFAULT_SHUTDOWN_TIMEOUT_MS} ms`);
    expect(serverCleanup).not.toHaveBeenCalled();
  });
});
