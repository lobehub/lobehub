/**
 * Kubernetes probes and graceful shutdown for the standalone server.
 *
 * A management listener (port 9090 by default) answers `/livez`, `/startupz`, `/readyz` and
 * `/metrics` (Prometheus text, see `./metrics`) without touching the application, its middleware,
 * the database or Redis.
 *
 * The server registers its own SIGTERM/SIGINT cleanup before the lifecycle starts: that cleanup
 * closes the HTTP listener, waits for open connections and pending after-response work, and exits.
 * This module takes those handlers over so that a signal first marks the Pod not ready, keeps
 * accepting requests while the endpoint removal propagates, and only then hands over to the
 * server's cleanup. From the signal on, every response tells its client to reconnect elsewhere,
 * and a watchdog bounds the whole shutdown below the Pod's termination grace period.
 *
 * Resumable subscription streams never finish on their own; they are closed once the listener
 * stops accepting, so their clients reconnect to (or poll) a ready Pod instead of holding the
 * drain until the watchdog.
 */
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import { afterTaskStats } from '../../utils/requestScope';
import { DEFAULT_STALL_THRESHOLD_MS } from './metrics/eventLoopStalls';
import type { ServerMetricsOptions } from './metrics/index';
import { createServerMetrics } from './metrics/index';
import { DEFAULT_SLOW_REQUEST_MS } from './metrics/slowRequests';

export const DEFAULT_MANAGEMENT_PORT = 9090;
/**
 * How long a process that is told to stop takes requests as before. A load balancer learns it from
 * the probes: three that are five seconds apart. `Notice` in go/pkg/shutdown is the same.
 */
export const DEFAULT_SHUTDOWN_DRAIN_DELAY_MS = 15_000;
/** 29.5 minutes: fires before SIGKILL with `terminationGracePeriodSeconds: 1800`. */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 1_770_000;
/**
 * 59.5 minutes where the Go engine is deployed: its tools run here, and one that is cut off cannot
 * be run again. Fires before SIGKILL with `terminationGracePeriodSeconds: 3600`.
 */
export const GO_SHUTDOWN_TIMEOUT_MS = 3_570_000;
/** setTimeout clamps anything longer to 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Event subscriptions that run until the client leaves; the drain ends them and the client polls
 * or reconnects. AI generation streams are not listed: they finish on their own and must not be cut.
 */
export const RESUMABLE_STREAM_PATHS = [
  '/webapi/document/events',
  '/webapi/topic-comment/events',
  '/webapi/resource/events',
  '/api/acceptance-review/v1/events',
];

const LOG_PREFIX = '[lifecycle]';
const SIGNALS = ['SIGTERM', 'SIGINT'] as const;
/** A cleanup that exits with 128 + the signal number once every request is done. */
const FRAMEWORK_EXIT_CODES = new Set([130, 143]);

type ShutdownSignal = (typeof SIGNALS)[number];
type Listener = (...args: any[]) => void;

/** The parts of `process` the lifecycle uses; tests pass an EventEmitter. */
export interface LifecycleHost {
  exit: (code: number) => void;
  exitCode?: number | string | null;
  listeners: (event: string) => unknown[];
  on: (event: string, listener: Listener) => unknown;
  removeListener: (event: string, listener: Listener) => unknown;
}

export interface LifecycleLogger {
  error: (message: string) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
}

export interface LifecycleOptions {
  drainDelayMs?: number;
  env?: Record<string, string | undefined>;
  extendMetrics?: ServerMetricsOptions['extend'];
  host?: LifecycleHost;
  logger?: LifecycleLogger;
  managementHost?: string;
  managementPort?: number;
  /**
   * What requests cannot do without: `/readyz` returns 503 until it resolves. Called once the
   * application has started. Nothing restarts the Pod meanwhile, so it should try until it succeeds.
   */
  readyWhen?: () => Promise<unknown>;
  /** Request paths whose open responses are closed when the listener stops accepting. */
  resumableStreamPaths?: readonly string[];
  /** Route templates for the metrics' `route` label. */
  routeTemplates?: Iterable<string>;
  timeoutMs?: number;
  trpcRouters?: ServerMetricsOptions['trpcRouters'];
}

export interface KubernetesLifecycle {
  /** Stops listening and restores the original signal handlers. Tests only. */
  dispose: () => Promise<void>;
  /** The management listener's port (useful when it was started on port 0). */
  managementPort: number;
  /**
   * Application initialisation is complete: `/startupz` returns 200, and `/readyz` too as soon as
   * `readyWhen` resolves.
   */
  markStarted: () => void;
}

interface RequestStartMessage {
  request: IncomingMessage;
  response: ServerResponse;
  server: Server;
  socket: Socket;
}

const readDuration = (
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  logger: LifecycleLogger,
  { allowZero }: { allowZero: boolean },
) => {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > MAX_TIMER_MS || (!allowZero && !value)) {
    logger.warn(`${LOG_PREFIX} ignoring invalid ${name}=${JSON.stringify(raw)}; using ${fallback}`);
    return fallback;
  }
  return value;
};

const unfinishedAfterTasks = () => {
  const { queued, running } = afterTaskStats();
  return queued + running;
};

interface OpenRequest {
  path: string;
  socket: Socket;
}

export async function createKubernetesLifecycle(
  options: LifecycleOptions = {},
): Promise<KubernetesLifecycle> {
  const host = options.host ?? process;
  const logger = options.logger ?? console;
  const env = options.env ?? process.env;
  const defaultTimeoutMs = env.AGENT_RUNTIME_WORKER_URL
    ? GO_SHUTDOWN_TIMEOUT_MS
    : DEFAULT_SHUTDOWN_TIMEOUT_MS;
  let drainDelayMs =
    options.drainDelayMs ??
    readDuration(env, 'SHUTDOWN_DRAIN_DELAY_MS', DEFAULT_SHUTDOWN_DRAIN_DELAY_MS, logger, {
      allowZero: true,
    });
  let timeoutMs =
    options.timeoutMs ??
    readDuration(env, 'SHUTDOWN_TIMEOUT_MS', defaultTimeoutMs, logger, {
      allowZero: false,
    });
  if (drainDelayMs >= timeoutMs) {
    logger.warn(
      `${LOG_PREFIX} drain delay ${drainDelayMs} ms is not shorter than the shutdown timeout ` +
        `${timeoutMs} ms; using ${DEFAULT_SHUTDOWN_DRAIN_DELAY_MS} and ${defaultTimeoutMs}`,
    );
    drainDelayMs = DEFAULT_SHUTDOWN_DRAIN_DELAY_MS;
    timeoutMs = defaultTimeoutMs;
  }
  const resumableStreamPaths = new Set(options.resumableStreamPaths ?? RESUMABLE_STREAM_PATHS);
  const metrics = createServerMetrics({
    extend: options.extendMetrics,
    routeTemplates: options.routeTemplates ?? [],
    slowRequestMs: readDuration(env, 'SLOW_REQUEST_LOG_MS', DEFAULT_SLOW_REQUEST_MS, logger, {
      allowZero: true,
    }),
    stallStackCaptureMs: readDuration(env, 'EVENT_LOOP_STALL_STACK_MS', 0, logger, {
      allowZero: true,
    }),
    stallThresholdMs: readDuration(
      env,
      'EVENT_LOOP_STALL_THRESHOLD_MS',
      DEFAULT_STALL_THRESHOLD_MS,
      logger,
      { allowZero: false },
    ),
    trpcRouters: options.trpcRouters,
    warn: (message) => logger.warn(message),
  });

  let started = false;
  /** Never taken back: a Pod that has what it needs keeps serving. */
  let ready = false;
  let draining = false;
  let stoppedAccepting = false;
  let watchdogFired = false;
  let signalledAt = 0;
  const timers: NodeJS.Timeout[] = [];
  const open = new Map<ServerResponse, OpenRequest>();

  /**
   * Makes a response the last one on its connection, by telling the client so. One that has sent its
   * headers, or that sets `Connection: keep-alive` itself as the SSE helpers do, told it otherwise:
   * the client may be sending its next request there, which gets the answer that says so. Only when
   * nothing new is accepted does such a connection end with its response.
   */
  const closeConnectionAfter = (response: ServerResponse, socket: Socket) => {
    if (!response.headersSent) response.shouldKeepAlive = false;
    response.once('finish', () => {
      if (stoppedAccepting) socket.destroySoon();
    });
  };

  const management = createServer((request, response) => {
    const path = request.url?.split('?', 1)[0];
    const reply = (status: number, body: Record<string, unknown>) => {
      response.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json',
      });
      response.end(request.method === 'HEAD' ? undefined : JSON.stringify(body));
    };

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      return reply(405, { status: 'method_not_allowed' });
    }

    switch (path) {
      case '/livez': {
        return reply(200, { status: 'ok' });
      }
      case '/startupz': {
        return started ? reply(200, { status: 'ok' }) : reply(503, { status: 'starting' });
      }
      case '/readyz': {
        if (draining) return reply(503, { status: 'draining' });
        if (ready) return reply(200, { status: 'ok' });
        return reply(503, { status: started ? 'waiting' : 'starting' });
      }
      case '/metrics': {
        metrics.render().then(
          (body) => {
            response.writeHead(200, {
              'Cache-Control': 'no-store',
              'Content-Type': metrics.contentType,
            });
            response.end(request.method === 'HEAD' ? undefined : body);
          },
          (error: Error) => {
            logger.error(`${LOG_PREFIX} rendering metrics failed: ${error.message}`);
            reply(500, { status: 'error' });
          },
        );
        return;
      }
      default: {
        return reply(404, { status: 'not_found' });
      }
    }
  });

  // Every HTTP server in the process publishes here; only the application's requests count.
  const onRequestStart = (message: unknown) => {
    const { request, response, server, socket } = message as RequestStartMessage;
    if (server === management) return;

    open.set(response, { path: request.url?.split('?', 1)[0] ?? '', socket });
    const done = () => {
      if (!open.delete(response)) return;
      if (stoppedAccepting && open.size === 0) {
        logger.info(`${LOG_PREFIX} 0 requests open; finishing pending work before exit`);
      }
    };
    response.once('finish', done);
    response.once('close', done);
    if (draining) closeConnectionAfter(response, socket);
    // Last, and never allowed to throw: metrics must not affect the drain or the request.
    try {
      metrics.onRequest(request, response);
    } catch (error) {
      logger.error(`${LOG_PREFIX} tracking request metrics failed: ${(error as Error).message}`);
    }
  };
  subscribe('http.server.request.start', onRequestStart);

  // Take over the server's cleanup so it runs only after the drain delay.
  const frameworkHandlers = new Map<ShutdownSignal, Listener[]>();
  for (const signal of SIGNALS) {
    const handlers = host.listeners(signal) as Listener[];
    for (const handler of handlers) host.removeListener(signal, handler);
    frameworkHandlers.set(signal, handlers);
  }
  if (frameworkHandlers.get('SIGTERM')!.length === 0) {
    throw new Error(
      `${LOG_PREFIX} no SIGTERM handler to drain with: start this after the server installs its ` +
        'signal handlers',
    );
  }

  const stopAccepting = (signal: ShutdownSignal) => {
    stoppedAccepting = true;
    logger.info(
      `${LOG_PREFIX} stopped accepting new connections; ${open.size} request(s) open, ` +
        `${unfinishedAfterTasks()} after() task(s) pending, exit after they finish`,
    );
    const handlers = frameworkHandlers.get(signal)!.length
      ? frameworkHandlers.get(signal)!
      : frameworkHandlers.get('SIGTERM')!;
    for (const handler of handlers) handler.call(host, signal);

    // Cut subscriptions the way a platform deadline would; their clients reconnect or poll.
    const subscriptions = [...open.values()].filter(({ path }) => resumableStreamPaths.has(path));
    if (subscriptions.length === 0) return;
    logger.info(`${LOG_PREFIX} closing ${subscriptions.length} resumable subscription stream(s)`);
    // destroy(), not end(): the route keeps writing heartbeats until it sees the abort.
    for (const { socket } of subscriptions) socket.destroy();
  };

  const onSignal = (signal: ShutdownSignal) => {
    if (draining) {
      const remaining = Math.max(0, timeoutMs - (Date.now() - signalledAt));
      logger.warn(
        `${LOG_PREFIX} ${signal} received again; still draining ${open.size} open request(s), ` +
          `forced exit in ${remaining} ms`,
      );
      return;
    }

    draining = true;
    signalledAt = Date.now();
    logger.info(
      `${LOG_PREFIX} ${signal} received; draining: readiness 503, accepting new requests for ` +
        `${drainDelayMs} ms, ${open.size} request(s) open, forced exit in ${timeoutMs} ms`,
    );
    for (const [response, { socket }] of open) closeConnectionAfter(response, socket);

    timers.push(
      setTimeout(() => {
        watchdogFired = true;
        logger.error(
          `${LOG_PREFIX} shutdown timed out after ${timeoutMs} ms with ${open.size} request(s) ` +
            `still open and ${unfinishedAfterTasks()} after() task(s) unfinished; exiting 1 and ` +
            'abandoning them',
        );
        host.exit(1);
      }, timeoutMs),
      setTimeout(() => stopAccepting(signal), drainDelayMs),
    );
  };

  for (const signal of SIGNALS) host.on(signal, onSignal);

  const onExit = (code: number) => {
    if (!draining || watchdogFired) return;
    // A complete drain is a successful stop, not a signal death.
    if (stoppedAccepting && FRAMEWORK_EXIT_CODES.has(code)) host.exitCode = 0;
    logger.info(
      `${LOG_PREFIX} exited ${host.exitCode ?? code} after ${Date.now() - signalledAt} ms of ` +
        'shutdown',
    );
  };
  host.on('exit', onExit);

  await new Promise<void>((resolve, reject) => {
    management.once('error', reject);
    management.listen(
      options.managementPort ?? DEFAULT_MANAGEMENT_PORT,
      options.managementHost ?? '0.0.0.0',
      () => {
        management.off('error', reject);
        resolve();
      },
    );
  });
  // Probes never keep a finished process alive.
  management.unref();

  return {
    dispose: async () => {
      for (const timer of timers) clearTimeout(timer);
      metrics.stop();
      unsubscribe('http.server.request.start', onRequestStart);
      host.removeListener('exit', onExit);
      for (const signal of SIGNALS) {
        host.removeListener(signal, onSignal);
        for (const handler of frameworkHandlers.get(signal)!) host.on(signal, handler);
      }
      await new Promise((resolve) => management.close(resolve));
    },
    managementPort: (management.address() as AddressInfo).port,
    markStarted: () => {
      if (started) return;
      started = true;
      if (!options.readyWhen) {
        ready = true;
        logger.info(`${LOG_PREFIX} started; startup and readiness probes return 200`);
        return;
      }
      logger.info(`${LOG_PREFIX} started; startup probe returns 200, readiness probe waits`);
      options.readyWhen().then(
        () => {
          ready = true;
          logger.info(`${LOG_PREFIX} ready; readiness probe returns 200`);
        },
        (error: Error) => logger.error(`${LOG_PREFIX} cannot become ready: ${error.message}`),
      );
    },
  };
}

const LIFECYCLE_KEY = Symbol.for('lobehub.kubernetesLifecycle');
type LifecycleGlobal = typeof globalThis & {
  [LIFECYCLE_KEY]?: Promise<KubernetesLifecycle>;
};

export function startKubernetesLifecycle(options?: LifecycleOptions) {
  const runtime = globalThis as LifecycleGlobal;
  return (runtime[LIFECYCLE_KEY] ??= createKubernetesLifecycle(options));
}
