import { createServer as createHttpServer, request, type ServerResponse } from 'node:http';
import { type AddressInfo, createServer as createTcpServer, type Socket } from 'node:net';

import { Gauge } from '@prometheus-io/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { afterResponse } from '../../../utils/requestScope';
import { createServerMetrics, HTTP_DURATION_BUCKETS, type ServerMetrics } from './index';

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ROUTES = ['/webapi/chat/[provider]', '/api/agent/[[...route]]', '/trpc/lambda/[trpc]'];

function start() {
  const warnings: string[] = [];
  const metrics = createServerMetrics({
    routeTemplates: ROUTES,
    trpcRouters: { lambda: ['message'] },
    warn: (message) => warnings.push(message),
  });
  cleanups.push(() => metrics.stop());
  return { metrics, warnings };
}

/** Reads one sample, e.g. `value(body, 'lobehub_http_requests_in_flight')`. */
const value = (body: string, sample: string) => {
  const line = body.split('\n').find((candidate) => candidate.startsWith(`${sample} `));
  return line === undefined ? undefined : Number(line.slice(sample.length + 1));
};

/**
 * An application server tracked by `metrics`. `/webapi/chat/*` streams SSE until `finish()`,
 * `/implicit-stream` streams NDJSON through setHeader + write, `/boom` throws in the handler
 * (Node answers nothing and the socket is destroyed), `/fail` answers 500, `/hang` never answers.
 */
async function application(metrics: ServerMetrics) {
  const streams: ServerResponse[] = [];
  const server = createHttpServer((req, res) => {
    if (req.url?.startsWith('/webapi/chat/')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write('data: open\n\n');
      streams.push(res);
      return;
    }
    if (req.url === '/implicit-stream') {
      res.setHeader('content-type', 'application/x-ndjson');
      res.write('{"open":true}\n');
      streams.push(res);
      return;
    }
    if (req.url === '/boom') {
      req.socket.destroy(new Error('handler crashed'));
      return;
    }
    if (req.url === '/hang') return;
    if (req.url === '/fail') {
      res.statusCode = 500;
      res.end('fail');
      return;
    }
    res.end('ok');
  });
  server.prependListener('request', metrics.onRequest);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;

  /** Sends a request; resolves once the response headers arrive, or on a connection error. */
  const clients = new Set<ReturnType<typeof request>>();
  const send = (method: string, path: string) =>
    new Promise<{ abort: () => void; body: Promise<string>; status?: number }>((resolve) => {
      const req = request({ agent: false, host: '127.0.0.1', method, path, port });
      clients.add(req);
      req.on('error', () => resolve({ abort: () => {}, body: Promise.resolve('') }));
      req.on('response', (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        const ended = new Promise<string>((done) => {
          res.on('end', () => done(body));
          res.on('close', () => done(body));
        });
        resolve({ abort: () => req.destroy(), body: ended, status: res.statusCode });
      });
      req.end();
    });

  return {
    /** Disconnects every client request, answered or not. */
    abortAll: () => {
      for (const req of clients) req.destroy();
    },
    finish: () => {
      for (const stream of streams.splice(0)) stream.end('data: complete\n\n');
    },
    send,
  };
}

describe('createServerMetrics', () => {
  it('exposes every capacity metric', async () => {
    const { metrics } = start();
    const body = await metrics.render();

    for (const name of [
      'process_cpu_seconds_total',
      'process_resident_memory_bytes',
      'nodejs_heap_size_used_bytes',
      'nodejs_gc_duration_seconds',
      'nodejs_eventloop_lag_p99_seconds',
      'nodejs_eventloop_lag_max_seconds',
      'lobehub_eventloop_lag_recent_max_seconds',
      'lobehub_eventloop_stalls_total',
      'lobehub_eventloop_stall_seconds_total',
      'lobehub_eventloop_stall_threshold_seconds',
      'lobehub_http_requests_in_flight',
      'lobehub_http_streams_in_flight',
      'lobehub_http_request_duration_seconds',
    ]) {
      expect(body).toContain(`# TYPE ${name} `);
    }
    expect(value(body, 'lobehub_http_requests_in_flight')).toBe(0);
    expect(value(body, 'lobehub_eventloop_stall_threshold_seconds')).toBe(0.5);
    expect(metrics.contentType).toMatch(/^text\/plain/);
  });

  it('exposes after() tasks in flight and failed', async () => {
    const { metrics } = start();
    const work = Promise.withResolvers<void>();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    cleanups.push(() => errorSpy.mockRestore());

    afterResponse(work.promise);
    afterResponse(() => {
      throw new Error('boom');
    });
    await new Promise((resolve) => setImmediate(resolve));
    const body = await metrics.render();

    expect(body).toContain('# TYPE lobehub_after_tasks_failed_total counter');
    expect(value(body, 'lobehub_after_tasks_in_flight')).toBe(1);
    expect(value(body, 'lobehub_after_tasks_queued')).toBe(0);
    expect(value(body, 'lobehub_after_tasks_failed_total')).toBe(1);

    work.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(value(await metrics.render(), 'lobehub_after_tasks_in_flight')).toBe(0);
  });

  it('records each request once, by method, route template and status class', async () => {
    const { metrics } = start();
    const app = await application(metrics);

    expect((await app.send('POST', '/trpc/lambda/message.list,message.get?batch=1')).status).toBe(
      200,
    );
    expect((await app.send('GET', '/fail')).status).toBe(500);
    expect((await app.send('PROPFIND', '/api/agent/run')).status).toBe(200);
    await vi.waitFor(() => expect(metrics.http.inFlight).toBe(0));

    const body = await metrics.render();
    const trpc = 'method="POST",route="/trpc/lambda/message.*",status_class="2xx"';
    expect(value(body, `lobehub_http_request_duration_seconds_count{${trpc}}`)).toBe(1);
    expect(value(body, `lobehub_http_request_duration_seconds_bucket{le="1800",${trpc}}`)).toBe(1);
    expect(
      value(
        body,
        'lobehub_http_request_duration_seconds_count{method="GET",route="page",status_class="5xx"}',
      ),
    ).toBe(1);
    const buckets = [...body.matchAll(/duration_seconds_bucket\{le="([^"]+)",method="GET"/g)].map(
      ([, le]) => le,
    );
    expect(buckets).toEqual([...HTTP_DURATION_BUCKETS.map(String), '+Inf']);
    expect(body).not.toContain('message.list');
    expect(
      value(
        body,
        'lobehub_http_request_duration_seconds_count{method="other",route="/api/agent/[[...route]]",status_class="2xx"}',
      ),
    ).toBe(1);
  });

  it('records a response closed before its headers as 4xx', async () => {
    const { metrics } = start();
    const app = await application(metrics);

    const hang = app.send('POST', '/hang');
    await vi.waitFor(() => expect(metrics.http.inFlight).toBe(1));
    const req = await Promise.race([hang, new Promise((resolve) => setTimeout(resolve, 50))]);
    expect(req).toBeUndefined();
    app.abortAll();

    await vi.waitFor(() => expect(metrics.http.inFlight).toBe(0));
    expect(
      value(
        await metrics.render(),
        'lobehub_http_request_duration_seconds_count{method="POST",route="other",status_class="4xx"}',
      ),
    ).toBe(1);
  });

  it('returns the in-flight count to 0 when a request ends in an error', async () => {
    const { metrics } = start();
    const app = await application(metrics);

    await app.send('GET', '/boom');
    await app.send('GET', '/fail');

    await vi.waitFor(async () =>
      expect(value(await metrics.render(), 'lobehub_http_requests_in_flight')).toBe(0),
    );
    const body = await metrics.render();
    expect(
      value(
        body,
        'lobehub_http_request_duration_seconds_count{method="GET",route="page",status_class="5xx"}',
      ),
    ).toBe(1);
  });

  it('counts a stream until its body finishes and times it to the last chunk', async () => {
    const { metrics } = start();
    const app = await application(metrics);
    const gauges = async () => {
      const body = await metrics.render();
      return [
        value(body, 'lobehub_http_requests_in_flight'),
        value(body, 'lobehub_http_streams_in_flight'),
      ];
    };

    const chat = await app.send('POST', '/webapi/chat/openai');
    const ndjson = await app.send('GET', '/implicit-stream');
    await app.send('GET', '/plain');
    await vi.waitFor(async () => expect(await gauges()).toEqual([2, 2]));

    await new Promise((resolve) => setTimeout(resolve, 60));
    app.finish();
    expect(await chat.body).toBe('data: open\n\ndata: complete\n\n');
    await ndjson.body;
    await vi.waitFor(async () => expect(await gauges()).toEqual([0, 0]));

    const body = await metrics.render();
    const labels = 'method="POST",route="/webapi/chat/[provider]",status_class="2xx"';
    expect(value(body, `lobehub_http_request_duration_seconds_count{${labels}}`)).toBe(1);
    expect(value(body, `lobehub_http_request_duration_seconds_sum{${labels}}`)).toBeGreaterThan(
      0.05,
    );
  });

  it('returns the stream gauge to 0 when the client disconnects mid-stream', async () => {
    const { metrics } = start();
    const app = await application(metrics);

    const chat = await app.send('POST', '/webapi/chat/anthropic');
    await vi.waitFor(() => expect(metrics.http.streamsInFlight).toBe(1));
    chat.abort();

    await vi.waitFor(async () => {
      const body = await metrics.render();
      expect(value(body, 'lobehub_http_streams_in_flight')).toBe(0);
      expect(value(body, 'lobehub_http_requests_in_flight')).toBe(0);
    });
  });

  it('renders the metrics that extend registers', async () => {
    const metrics = createServerMetrics({
      extend: (registry) => {
        new Gauge({
          collect() {
            this.set(3);
          },
          help: 'test',
          name: 'lobehub_test_extension',
          registers: [registry],
        });
      },
      routeTemplates: [],
      warn: () => {},
    });
    cleanups.push(() => metrics.stop());

    expect(value(await metrics.render(), 'lobehub_test_extension')).toBe(3);
  });

  it('counts and logs an event loop stall with the requests in flight', async () => {
    const { metrics, warnings } = start();
    const app = await application(metrics);
    await app.send('POST', '/webapi/chat/openai');
    // Let the sampler arm before blocking the loop.
    await new Promise((resolve) => setTimeout(resolve, 30));

    const until = performance.now() + 600;
    while (performance.now() < until) {
      // Block the event loop past the 500 ms stall threshold.
    }

    await vi.waitFor(() => expect(warnings).toHaveLength(1));
    expect(warnings[0]).toMatch(
      /^\[metrics\] event loop blocked for \d+ ms \(threshold 500 ms\); in flight: POST \/webapi\/chat\/\[provider\] \d+ms$/,
    );
    const body = await metrics.render();
    expect(value(body, 'lobehub_eventloop_stalls_total')).toBe(1);
    expect(value(body, 'lobehub_eventloop_lag_recent_max_seconds')).toBeGreaterThanOrEqual(0.5);
    app.finish();
  });
});
