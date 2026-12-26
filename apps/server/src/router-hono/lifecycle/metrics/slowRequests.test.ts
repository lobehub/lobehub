import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, describe, expect, it } from 'vitest';

import { type MeasurablePool, registerPoolForMetrics } from '@/database/core/poolMetrics';
import { instrumentRedisClient } from '@/server/utils/agentLoopObservation/redis';

import { createServerMetrics } from './index';
import { createSlowRequestLog, MAX_LINES_PER_MINUTE } from './slowRequests';

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const block = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};

/** A pool that makes its caller wait for a connection, and a connection that answers slowly. */
const slowPool = (waitMs: number, queryMs: number) => {
  const client = { query: (..._args: unknown[]) => sleep(queryMs, { rows: [] }) as unknown };
  const pool = {
    connect: () => sleep(waitMs, client) as unknown,
    idleCount: 0,
    on: (_event: 'connect', listener: (value: typeof client) => void) => listener(client),
    totalCount: 1,
    waitingCount: 0,
  };
  registerPoolForMetrics('app', pool as unknown as MeasurablePool);
  return pool as { connect: () => Promise<{ query: (text: string) => Promise<unknown> }> };
};

/** A server measured as in production: the metrics hear of a request through Node's channel. */
const start = async (handlers: Record<string, () => Promise<unknown>>) => {
  const lines: Record<string, unknown>[] = [];
  const metrics = createServerMetrics({
    routeTemplates: ['/api/agent/[[...route]]'],
    slowRequestMs: 100,
    trpcRouters: { lambda: ['aiAgent', 'fileEditor'] },
    warn: (message) => message.startsWith('{') && lines.push(JSON.parse(message)),
  });
  const server = createServer((request, response) => {
    void handlers[request.url!.split('?')[0]]().then(() => response.end('ok'));
  });
  const onStart = (message: unknown) => {
    const started = message as {
      request: IncomingMessage;
      response: ServerResponse;
      server: unknown;
    };
    if (started.server === server) metrics.onRequest(started.request, started.response);
  };
  subscribe('http.server.request.start', onStart);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    unsubscribe('http.server.request.start', onStart);
    metrics.stop();
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  const get = async (path: string, init?: RequestInit) => {
    await (await fetch(`http://127.0.0.1:${port}${path}`, init)).text();
    // The response closes a moment after its last byte.
    await sleep(20);
  };
  return { get, lines };
};

const DECK = '/trpc/lambda/fileEditor.slides.get';

describe('slow request log', () => {
  it('tells how long a request waited for the database, Redis and a busy process', async () => {
    const pools: ReturnType<typeof slowPool>[] = [];
    const redis = instrumentRedisClient({
      sendCommand: (_command: { promise: Promise<unknown> }) => {},
    });
    const { get, lines } = await start({
      [DECK]: async () => {
        const client = await pools[0].connect();
        await client.query('select 1');
        await client.query('select 2');
        const promise = sleep(40, 'value');
        redis.sendCommand({ promise });
        await promise;
        block(120);
      },
      '/fast': async () => {},
    });
    pools.push(slowPool(80, 60));

    await get('/fast');
    await get(`${DECK}?input=secret`, {
      headers: { 'x-amzn-trace-id': 'Root=1-67891233-abcdef012345678912345678' },
    });

    expect(lines).toHaveLength(1);
    const [line] = lines as any[];
    expect(line).toMatchObject({
      db: { n: 2 },
      dbWait: { n: 1 },
      event: 'http.slow_request',
      method: 'GET',
      procedures: ['fileEditor.slides.get'],
      redis: { n: 1 },
      status: '2xx',
      traceId: '1-67891233-abcdef012345678912345678',
    });
    expect(line.durationMs).toBeGreaterThanOrEqual(350);
    expect(line.dbWait.ms).toBeGreaterThanOrEqual(75);
    expect(line.db.ms).toBeGreaterThanOrEqual(115);
    expect(line.redis.ms).toBeGreaterThanOrEqual(35);
    expect(line.loopBlockedMs).toBeGreaterThanOrEqual(100);
    expect(JSON.stringify(line)).not.toContain('secret');
  });

  it('keeps the accounts of parallel requests apart', async () => {
    const pools: ReturnType<typeof slowPool>[] = [];
    const { get, lines } = await start({
      '/idle': () => sleep(200),
      [DECK]: async () => {
        const client = await pools[0].connect();
        await client.query('select 1');
      },
    });
    pools.push(slowPool(60, 60));
    await Promise.all([get('/idle'), get(DECK)]);

    expect(lines).toHaveLength(2);
    const deck = lines.find((line) => line.procedures);
    const idle = lines.find((line) => !line.procedures);
    expect(deck).toMatchObject({ db: { n: 1 }, dbWait: { n: 1 } });
    expect(idle).not.toHaveProperty('db');
  });

  it('leaves out work that is slow by design', async () => {
    const { get, lines } = await start({
      '/api/agent/run': () => sleep(150),
      '/trpc/lambda/aiAgent.waitHeteroSteer': () => sleep(150),
    });
    await get('/api/agent/run', { method: 'POST' });
    await get('/trpc/lambda/aiAgent.waitHeteroSteer', { method: 'POST' });

    expect(lines).toEqual([]);
  });

  it('only counts the lines beyond the limit of a minute', () => {
    let now = 0;
    const lines: { suppressed?: number }[] = [];
    const log = createSlowRequestLog({
      loopBlockedMs: () => 0,
      now: () => now,
      thresholdMs: 100,
      warn: (message) => lines.push(JSON.parse(message)),
    });
    const request = {
      durationMs: 200,
      longPoll: false,
      method: 'GET',
      route: 'page',
      status: '2xx',
      stream: false,
    };
    const end = () => log.end({ io: {}, loopBlockedMs: 0 }, request);
    for (let index = 0; index < MAX_LINES_PER_MINUTE + 5; index += 1) end();
    expect(lines).toHaveLength(MAX_LINES_PER_MINUTE);

    now = 60_000;
    end();
    end();
    expect(lines.slice(MAX_LINES_PER_MINUTE).map(({ suppressed }) => suppressed)).toEqual([
      5,
      undefined,
    ]);
  });
});
