import { get } from 'node:http';

import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { afterResponse as after, requestScope } from '../utils/requestScope';
import { isStopping } from '../utils/shutdown';
import {
  createStandaloneServer,
  resolveStandaloneOptions,
  type StandaloneOptions,
} from './standaloneServer';

vi.mock('../utils/shutdown', () => ({ isStopping: vi.fn(() => false) }));

const baseOptions: StandaloneOptions = {
  host: '127.0.0.1',
  keepAliveTimeoutMs: 65_000,
  port: 0,
  shutdownTimeoutMs: 2000,
};
const servers: Array<{ close: () => Promise<unknown> }> = [];

const start = async (app: Hono, overrides: Partial<StandaloneOptions> = {}) => {
  const instance = createStandaloneServer(app, { ...baseOptions, ...overrides });
  await instance.listen();
  servers.push(instance);
  const address = instance.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return { ...instance, url: `http://127.0.0.1:${port}` };
};

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

describe('resolveStandaloneOptions', () => {
  it('binds all interfaces only in production by default', () => {
    expect(resolveStandaloneOptions({ NODE_ENV: 'production' }).host).toBe('0.0.0.0');
    expect(resolveStandaloneOptions({ NODE_ENV: 'development' }).host).toBe('localhost');
    expect(resolveStandaloneOptions({ HONO_HOST: '::', NODE_ENV: 'production' }).host).toBe('::');
  });

  it('reads timeouts and port from env with sane fallbacks', () => {
    expect(resolveStandaloneOptions({})).toMatchObject({
      keepAliveTimeoutMs: 65_000,
      port: 3011,
      shutdownTimeoutMs: 10_000,
    });
    // KEEP_ALIVE_TIMEOUT is the name the Next standalone server read and production still sets
    // (above the ALB's 1800 s idle timeout).
    expect(
      resolveStandaloneOptions({
        HONO_PORT: '4000',
        HONO_SHUTDOWN_TIMEOUT_MS: 'nope',
        KEEP_ALIVE_TIMEOUT: '1830000',
        PORT: '5000',
      }),
    ).toMatchObject({ keepAliveTimeoutMs: 1_830_000, port: 4000, shutdownTimeoutMs: 10_000 });
  });
});

describe('createStandaloneServer', () => {
  it('applies keep-alive timeouts to the node server and advertises them', async () => {
    const { server, url } = await start(
      new Hono().get('/', (c) => c.text('ok')),
      {
        keepAliveTimeoutMs: 70_000,
      },
    );

    expect(server.keepAliveTimeout).toBe(70_000);
    expect(server.headersTimeout).toBe(71_000);
    const response = await fetch(`${url}/`);
    expect(response.headers.get('keep-alive')).toBe('timeout=70');
  });

  it('sends its callers elsewhere from the start of the shutdown, before it closes', async () => {
    const { url } = await start(new Hono().get('/', (c) => c.text('ok')));
    expect((await fetch(`${url}/`)).headers.get('connection')).toBe('keep-alive');

    vi.mocked(isStopping).mockReturnValueOnce(true);
    expect((await fetch(`${url}/`)).headers.get('connection')).toBe('close');
  });

  it('fills x-forwarded-for from the socket only when the proxy did not set it', async () => {
    const app = new Hono().get('/ip', (c) => c.text(c.req.header('x-forwarded-for') ?? 'none'));
    const { url } = await start(app);

    expect(await (await fetch(`${url}/ip`)).text()).toBe('127.0.0.1');
    expect(
      await (
        await fetch(`${url}/ip`, { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } })
      ).text(),
    ).toBe('203.0.113.9, 10.0.0.1');
  });

  it('close() waits for after() tasks scheduled by finished requests', async () => {
    let release!: () => void;
    let finished = false;
    const app = new Hono().use('*', requestScope()).get('/work', (c) => {
      after(
        new Promise<void>((resolve) => {
          release = () => {
            finished = true;
            resolve();
          };
        }),
      );
      return c.text('queued');
    });
    const { close, url } = await start(app);
    await fetch(`${url}/work`);

    let result: string | undefined;
    const closing = close().then((r) => (result = r));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result).toBeUndefined();

    release();
    await closing;
    expect(finished).toBe(true);
    expect(result).toBe('closed');
  });

  it('close() bounds what runs after the drain by the same timeout', async () => {
    const app = new Hono().get('/', (c) => c.text('ok'));
    const onDrained = vi.fn(async () => {});
    const { close } = await start(app, { onDrained });
    await expect(close()).resolves.toBe('closed');
    expect(onDrained).toHaveBeenCalledTimes(1);

    const stuck = await start(app, {
      logger: { error: () => {}, info: () => {} },
      onDrained: () => new Promise(() => {}),
      shutdownTimeoutMs: 100,
    });
    await expect(stuck.close()).resolves.toBe('timeout');
  });

  it('close() logs how many after() tasks it drains, while and once they finish', async () => {
    const work = Promise.withResolvers<void>();
    const lines: string[] = [];
    const push = (line: string) => lines.push(line);
    const app = new Hono().use('*', requestScope()).get('/work', (c) => {
      after(work.promise);
      return c.text('queued');
    });
    const { close, url } = await start(app, {
      drainProgressIntervalMs: 20,
      logger: { error: push, info: push },
      shutdownTimeoutMs: undefined,
    });
    await fetch(`${url}/work`);

    const closing = close();
    try {
      await new Promise((resolve) => setTimeout(resolve, 70));
      expect(lines).toContain('[after] 0 requests open; draining 1 after() task(s)');
      expect(lines).toContainEqual(
        expect.stringMatching(/^\[after\] still draining 1 after\(\) task\(s\) after \d+ ms$/),
      );
    } finally {
      work.resolve();
    }
    await closing;
    expect(lines.at(-1)).toMatch(/^\[after\] drained 1 after\(\) task\(s\) in \d+ ms$/);
  });

  it('close() logs the after() tasks it abandons at the shutdown timeout', async () => {
    const stuck = Promise.withResolvers<void>();
    const lines: string[] = [];
    const push = (line: string) => lines.push(line);
    const app = new Hono().use('*', requestScope()).get('/stuck', (c) => {
      after(stuck.promise);
      return c.text('queued');
    });
    const { close, url } = await start(app, {
      logger: { error: push, info: push },
      shutdownTimeoutMs: 100,
    });
    await fetch(`${url}/stuck`);

    try {
      await expect(close()).resolves.toBe('timeout');
      expect(lines.at(-1)).toBe(
        '[after] shutdown timed out after 100 ms; abandoning 1 unfinished after() task(s)',
      );
    } finally {
      stuck.resolve();
    }
  });

  it('close() waits for a held promise whose client left before the handler answered', async () => {
    const work = Promise.withResolvers<void>();
    const app = new Hono().use('*', requestScope()).get('/held', async (c) => {
      after(work.promise);
      await work.promise;
      return c.text('done');
    });
    const { close, url } = await start(app, { shutdownTimeoutMs: undefined });

    await new Promise<void>((resolve) => {
      const request = get(`${url}/held`);
      request.on('error', () => resolve());
      setTimeout(() => request.destroy(), 20);
    });

    let result: string | undefined;
    const closing = close().then((r) => (result = r));
    try {
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(result).toBeUndefined();
    } finally {
      work.resolve();
    }
    await expect(closing).resolves.toBe('closed');
  });

  it('close() gives up after the shutdown timeout', async () => {
    const stuck = Promise.withResolvers<void>();
    const app = new Hono().use('*', requestScope()).get('/stuck', (c) => {
      after(stuck.promise);
      return c.text('queued');
    });
    const { close, url } = await start(app, { shutdownTimeoutMs: 100 });
    await fetch(`${url}/stuck`);

    await expect(close()).resolves.toBe('timeout');
    // Pending after() work is process-wide; left pending, it would hold every later drain.
    stuck.resolve();
  });

  it('close() lets an answer finish, cuts subscriptions, and then ends at once', async () => {
    const answer = Promise.withResolvers<void>();
    const stream = (rest: Promise<void>) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start: async (controller) => {
            controller.enqueue(new TextEncoder().encode('half '));
            await rest;
            controller.enqueue(new TextEncoder().encode('done'));
            controller.close();
          },
        }),
      );
    const app = new Hono()
      .get('/model', () => stream(answer.promise))
      .get('/webapi/document/events', () => stream(new Promise(() => {})));
    const { close, url } = await start(app, { shutdownTimeoutMs: undefined });
    const model = await fetch(`${url}/model`);
    const subscription = await fetch(`${url}/webapi/document/events?documentId=doc`);
    const text = model.text();

    let result: string | undefined;
    const closing = close().then((r) => (result = r));
    try {
      await expect(subscription.text()).rejects.toThrow();
      expect(result).toBeUndefined();
    } finally {
      answer.resolve();
    }
    expect(await text).toBe('half done');
    // The kept connection must not hold the exit until its idle timeout.
    const finishedAt = Date.now();
    await closing;
    expect(Date.now() - finishedAt).toBeLessThan(2000);
  });

  // Under the Kubernetes lifecycle its watchdog (SHUTDOWN_TIMEOUT_MS) is the only bound.
  it('close() without a shutdown timeout of its own waits for after() work however long', async () => {
    const work = Promise.withResolvers<void>();
    const app = new Hono().use('*', requestScope()).get('/work', (c) => {
      after(work.promise);
      return c.text('queued');
    });
    const { close, url } = await start(app, { shutdownTimeoutMs: undefined });
    await fetch(`${url}/work`);

    let result: string | undefined;
    const closing = close().then((r) => (result = r));
    // A real wait, as in the test above: the server and fetch run on real sockets, which fake
    // timers would stall. Any timer the server arms would fire well within it.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result).toBeUndefined();

    work.resolve();
    await expect(closing).resolves.toBe('closed');
  });

  it('survives a response body that errors after the headers are sent', async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    try {
      const app = new Hono()
        .get('/broken', () => {
          const encoder = new TextEncoder();
          return new Response(
            new ReadableStream<Uint8Array>({
              pull: async (controller) => {
                controller.enqueue(encoder.encode('partial'));
                await new Promise((resolve) => setTimeout(resolve, 20));
                controller.error(new Error('upstream reset'));
              },
            }),
            { headers: { 'content-type': 'text/plain' } },
          );
        })
        .get('/ok', (c) => c.text('ok'));
      const { url } = await start(app);

      const broken = await fetch(`${url}/broken`);
      await expect(broken.text()).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(uncaught).toEqual([]);
      expect(await (await fetch(`${url}/ok`)).text()).toBe('ok');
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('aborts the request signal, cancels the body and runs after() work when the client leaves', async () => {
    let aborted = false;
    let cancelled = false;
    let afterRan = false;
    const app = new Hono().use('*', requestScope()).get('/stream', (c) => {
      c.req.raw.signal.addEventListener('abort', () => (aborted = true));
      after(async () => {
        afterRan = true;
      });
      const encoder = new TextEncoder();
      let timer: ReturnType<typeof setInterval>;
      return new Response(
        new ReadableStream<Uint8Array>({
          cancel: () => {
            cancelled = true;
            clearInterval(timer);
          },
          start: (controller) => {
            timer = setInterval(() => controller.enqueue(encoder.encode('data: tick\n\n')), 10);
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const { url } = await start(app);

    await new Promise<void>((resolve, reject) => {
      const request = get(`${url}/stream`, (response) => {
        response.once('data', () => {
          request.destroy();
          resolve();
        });
      });
      request.on('error', (error) => {
        if (!request.destroyed) reject(error);
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(aborted).toBe(true);
    expect(cancelled).toBe(true);
    expect(afterRan).toBe(true);
  });

  it('cancels the body without logging when the client left before the response was ready', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let cancelled = false;
    let markLeft: () => void;
    const left = new Promise<void>((resolve) => (markLeft = resolve));
    const app = new Hono().get('/slow', async (c) => {
      c.req.raw.signal.addEventListener('abort', () => markLeft());
      await left;
      return new Response(
        new ReadableStream<Uint8Array>({
          cancel: () => {
            cancelled = true;
          },
        }),
      );
    });
    try {
      const { url } = await start(app);

      await new Promise<void>((resolve) => {
        const request = get(`${url}/slow`);
        request.on('error', () => resolve());
        setTimeout(() => request.destroy(), 20);
      });
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(cancelled).toBe(true);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it('takes the first X-Forwarded-Proto value a proxy chain sends', async () => {
    const app = new Hono().get('/url', (c) => c.text(c.req.url));
    const { url } = await start(app);

    const response = await fetch(`${url}/url`, { headers: { 'x-forwarded-proto': 'https, http' } });
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/url$/);
  });

  it('keeps a path starting with // as a path on the request host', async () => {
    const app = new Hono().get('*', (c) => c.text(c.req.url));
    const { url } = await start(app);
    const port = new URL(url).port;

    const body = await new Promise<string>((resolve, reject) => {
      get({ host: '127.0.0.1', path: '//evil.example/settings', port }, (response) => {
        let text = '';
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => resolve(text));
      }).on('error', reject);
    });
    expect(body).toBe(`http://127.0.0.1:${port}//evil.example/settings`);
  });
});
