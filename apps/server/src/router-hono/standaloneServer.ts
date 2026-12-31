import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { InternalTls } from '@lobechat/proto/tls';
import type { Hono } from 'hono';

import { afterTaskStats, drainAfterTasks } from '../utils/requestScope';
import { isStopping } from '../utils/shutdown';
import { GO_SHUTDOWN_TIMEOUT_MS, RESUMABLE_STREAM_PATHS } from './lifecycle/lifecycle';

const DEFAULT_PORT = 3011;

export interface StandaloneLogger {
  error: (message: string) => void;
  info: (message: string) => void;
}

/** What the application gets from the connection, as `c.env`, on a server with `tls`. */
export interface CallerBindings {
  /** Which of LobeHub's services calls, by its certificate. */
  caller?: string;
}

export interface StandaloneOptions {
  drainProgressIntervalMs?: number;
  host: string;
  keepAliveTimeoutMs: number;
  logger?: StandaloneLogger;
  /** The last step of a shutdown, when no request or after() task is left. */
  onDrained?: () => Promise<unknown>;
  port: number;
  /**
   * How long `close` may take. Unset: no bound of its own, as under the Kubernetes lifecycle, whose
   * watchdog bounds it.
   */
  shutdownTimeoutMs?: number;
  /** Only lets LobeHub's other services in, which show a certificate. */
  tls?: InternalTls;
}

const parseInteger = (value: string | undefined, fallback: number) => {
  const parsed = Number.parseInt(value ?? '', 10);

  return Number.isNaN(parsed) || parsed < 0 ? fallback : parsed;
};

export const resolveStandaloneOptions = (
  env: Record<string, string | undefined> = process.env,
): StandaloneOptions => ({
  host: env.HONO_HOST || (env.NODE_ENV === 'production' ? '0.0.0.0' : 'localhost'),
  // The name the Next standalone server read; production sets it above the ALB's idle timeout.
  keepAliveTimeoutMs: parseInteger(env.KEEP_ALIVE_TIMEOUT, 65_000),
  port: parseInteger(env.HONO_PORT ?? env.PORT, DEFAULT_PORT),
  shutdownTimeoutMs: parseInteger(
    env.HONO_SHUTDOWN_TIMEOUT_MS,
    env.AGENT_RUNTIME_WORKER_URL ? GO_SHUTDOWN_TIMEOUT_MS : 10_000,
  ),
});

const normalizeRemoteAddress = (address: string | undefined) => address?.replace(/^::ffff:/, '');

const forwardedProtocol = (value: string | null) =>
  value?.split(',')[0]?.trim() === 'https' ? 'https' : 'http';

const createRequest = (request: IncomingMessage, fallbackHost: string, signal: AbortSignal) => {
  const headers = new Headers();

  for (const [key, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }

  const remoteAddress = normalizeRemoteAddress(request.socket.remoteAddress);
  if (!headers.has('x-forwarded-for') && remoteAddress) {
    headers.set('x-forwarded-for', remoteAddress);
  }

  const protocol = forwardedProtocol(headers.get('x-forwarded-proto'));
  const host = headers.get('host') || fallbackHost;
  const url = new URL(`${protocol}://${host}${request.url || '/'}`);

  const init: RequestInit & { duplex?: 'half' } = {
    headers,
    method: request.method,
    signal,
  };

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = Readable.toWeb(request) as ReadableStream<Uint8Array>;
    init.duplex = 'half';
  }

  return new Request(url, init);
};

const writeResponse = async (response: Response, outgoing: ServerResponse) => {
  if (outgoing.destroyed) {
    await response.body?.cancel().catch(() => {});
    return;
  }

  outgoing.statusCode = response.status;
  outgoing.statusMessage = response.statusText;

  const setCookie = response.headers.getSetCookie();

  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie' && setCookie.length > 0) return;
    // SSE helpers ask for keep-alive, which is wrong on the last response of a connection.
    if (key.toLowerCase() === 'connection' && !outgoing.shouldKeepAlive) return;
    outgoing.setHeader(key, value);
  });
  if (setCookie.length > 0) outgoing.setHeader('set-cookie', setCookie);

  if (!response.body) {
    outgoing.end();
    return;
  }

  try {
    await pipeline(Readable.fromWeb(response.body), outgoing);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.error('Hono standalone response stream failed:', error);
    }
  }
};

export type ShutdownResult = 'closed' | 'timeout';

export const createStandaloneServer = (app: Hono, options: StandaloneOptions) => {
  const fallbackHost = `${options.host}:${options.port}`;
  const open = new Map<ServerResponse, IncomingMessage>();
  let closing: Promise<ShutdownResult> | undefined;
  let leaving = false;
  const { tls } = options;
  const listener: RequestListener = (request, response) => {
    const controller = new AbortController();
    open.set(response, request);
    // A port for internal calls closes last. Its callers should go elsewhere before that.
    if (leaving || closing || isStopping()) response.shouldKeepAlive = false;
    response.once('close', () => {
      open.delete(response);
      if (!response.writableFinished) controller.abort();
      // Its connection would hold the exit until the keep-alive timeout.
      if (closing) setImmediate(() => server.closeIdleConnections());
    });

    void (async () => {
      try {
        await writeResponse(
          await app.fetch(
            createRequest(request, fallbackHost, controller.signal),
            tls && ({ caller: tls.callerOf(request.socket) } satisfies CallerBindings),
          ),
          response,
        );
      } catch (error) {
        console.error('Hono standalone request failed:', error);
        if (response.headersSent) {
          response.destroy();
          return;
        }
        response.statusCode = 500;
        response.end('Internal Server Error');
      }
    })();
  };
  const server = tls ? tls.createServer(listener) : createServer(listener);

  server.keepAliveTimeout = options.keepAliveTimeoutMs;
  server.headersTimeout = options.keepAliveTimeoutMs + 1000;

  const logger = options.logger ?? console;
  const unfinishedAfterTasks = () => {
    const { queued, running } = afterTaskStats();
    return queued + running;
  };

  /** Takes requests as before, but the client has to send its next one to another process. */
  const leave = () => {
    leaving = true;
    for (const response of open.keys()) {
      if (!response.headersSent) response.shouldKeepAlive = false;
    }
  };

  const close = () => {
    closing ??= new Promise<ShutdownResult>((resolve) => {
      let progress: ReturnType<typeof setInterval> | undefined;
      const timer =
        options.shutdownTimeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              clearInterval(progress);
              logger.error(
                `[after] shutdown timed out after ${options.shutdownTimeoutMs} ms; abandoning ` +
                  `${unfinishedAfterTasks()} unfinished after() task(s)`,
              );
              resolve('timeout');
            }, options.shutdownTimeoutMs);
      server.close(() => {
        const drainStartedAt = Date.now();
        const completedBefore = afterTaskStats().completed;
        logger.info(`[after] 0 requests open; draining ${unfinishedAfterTasks()} after() task(s)`);
        progress = setInterval(() => {
          logger.info(
            `[after] still draining ${unfinishedAfterTasks()} after() task(s) after ` +
              `${Date.now() - drainStartedAt} ms`,
          );
        }, options.drainProgressIntervalMs ?? 30_000);
        progress.unref();
        void drainAfterTasks().then(async () => {
          clearInterval(progress);
          logger.info(
            `[after] drained ${afterTaskStats().completed - completedBefore} after() task(s) in ` +
              `${Date.now() - drainStartedAt} ms`,
          );
          await options.onDrained?.();
          clearTimeout(timer);
          resolve('closed');
        });
      });
      server.closeIdleConnections();
      for (const [response, request] of open) {
        if (!response.headersSent) response.shouldKeepAlive = false;
        // Subscriptions never end by themselves. Their clients connect again.
        if (RESUMABLE_STREAM_PATHS.includes(request.url?.split('?', 1)[0] ?? ''))
          request.socket.destroy();
      }
    });

    return closing;
  };

  const listen = () =>
    new Promise<void>((resolve) => {
      server.listen(options.port, options.host, () => resolve());
    });

  return { close, leave, listen, server };
};
