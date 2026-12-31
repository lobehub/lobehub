/**
 * Prometheus metrics of the server, served by the Kubernetes lifecycle at `:9090/metrics`. The
 * metric names and labels are shared with admin, dc, ops and Market.
 *
 * - @prometheus-io/client's default process metrics: CPU, memory, heap, GC (`nodejs_gc_duration_seconds`),
 *   handles and `nodejs_eventloop_lag_*`.
 * - `lobehub_eventloop_*`: event loop stalls, see `eventLoopStalls.ts`.
 * - `lobehub_http_*`: requests and streams in flight and request duration, see `httpRequests.ts`.
 * - `http.slow_request` log lines: where the time of a slow request went, see `slowRequests.ts`.
 * - `lobehub_after_tasks_*`: after-response work waiting for its response, running, and failed.
 * - `lobehub_agent_*`: agent loop steps (phase durations, I/O per phase, TTFT), queue deliveries and
 *   step-lock heartbeats, fed by the agent loop observation, see `agentLoop.ts`.
 * - `lobehub_internal_*`: calls of LobeHub's other services, and the certificate shown to them, see
 *   `internalServices.ts`.
 * - whatever `extend` registers, such as the hosted build's database pool metrics.
 *
 * Nothing here does I/O on the request path; labels carry no user, workspace or model.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';

import { observePools } from '@/database/core/poolMetrics';

import { afterTaskStats } from '../../../utils/requestScope';
import { describeActiveAgentPhases, installAgentLoopMetrics } from './agentLoop';
import { installAgentRuntimeHostMetrics } from './agentRuntimeHost';
import { createEventLoopStalls, DEFAULT_STALL_THRESHOLD_MS } from './eventLoopStalls';
import { createHttpRequestMetrics } from './httpRequests';
import { installInternalServiceMetrics } from './internalServices';
import { createRouteClassifier, createTrpcProcedureReader } from './routeLabel';
import { createSlowRequestLog, DEFAULT_SLOW_REQUEST_MS } from './slowRequests';
import { type StallStackWatchdog, startStallStackWatchdog } from './stallStackWatchdog';
import { installTurnBrowserMetrics } from './turnBrowser';

/** Up to 30 minutes: chat replies and agent runs stream for a long time. */
export const HTTP_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800,
];

export interface ServerMetricsOptions {
  extend?: (registry: Registry) => void;
  /** Route templates for the `route` label; see `routeLabel.ts`. */
  routeTemplates: Iterable<string>;
  /** Requests that take this long are logged (`slowRequests.ts`); 0 turns the log off. */
  slowRequestMs?: number;
  /**
   * Blocked time after which a worker captures the main thread's stack once
   * (`stallStackWatchdog.ts`); 0 or unset leaves the watchdog off.
   */
  stallStackCaptureMs?: number;
  stallThresholdMs?: number;
  trpcRouters?: Record<string, readonly string[]>;
  warn: (message: string) => void;
}

export const createServerMetrics = ({
  extend,
  routeTemplates,
  slowRequestMs = DEFAULT_SLOW_REQUEST_MS,
  stallStackCaptureMs = 0,
  stallThresholdMs = DEFAULT_STALL_THRESHOLD_MS,
  trpcRouters,
  warn,
}: ServerMetricsOptions) => {
  const registry = new Registry();
  const registers = [registry];
  collectDefaultMetrics({ register: registry });

  const duration = new Histogram({
    buckets: HTTP_DURATION_BUCKETS,
    help: 'Application HTTP request duration until the response body is flushed or the connection closes.',
    labelNames: ['method', 'route', 'status_class'] as const,
    name: 'lobehub_http_request_duration_seconds',
    registers,
  });
  const slowRequests = createSlowRequestLog({
    loopBlockedMs: () => stalls.blockedMs(),
    thresholdMs: slowRequestMs,
    warn,
  });
  const http = createHttpRequestMetrics({
    classify: createRouteClassifier(routeTemplates, { trpcRouters }),
    observe: (labels, seconds) => duration.observe(labels, seconds),
    procedures: createTrpcProcedureReader({ trpcRouters }),
    slowRequests,
  });
  const stalls = createEventLoopStalls({
    agentPhases: (sinceMs) => describeActiveAgentPhases(sinceMs),
    inFlight: () => http.oldest(),
    stallThresholdMs,
    warn,
  });
  stalls.start();
  const uninstallAgentLoopMetrics = installAgentLoopMetrics(
    registers,
    // Statements come from the pools below, which also know the wait for a connection.
    slowRequests.enabled
      ? (resource, ms) => resource === 'redis' && slowRequests.record('redis', ms)
      : undefined,
  );
  const stopObservingPools = slowRequests.enabled
    ? observePools({
        acquire: (_pool, _outcome, seconds) => slowRequests.record('dbWait', seconds * 1000),
        query: (_pool, _outcome, seconds) => slowRequests.record('db', seconds * 1000),
      })
    : undefined;
  const uninstallTurnBrowserMetrics = installTurnBrowserMetrics(registers);
  const uninstallAgentRuntimeHostMetrics = installAgentRuntimeHostMetrics(registers);
  const uninstallInternalServiceMetrics = installInternalServiceMetrics(registers);
  let stackWatchdog: StallStackWatchdog | undefined;
  if (stallStackCaptureMs > 0) {
    try {
      stackWatchdog = startStallStackWatchdog({
        onStack: ({ blockedMs, frames, stalledSince }) => {
          // Logged once the loop is free; the phases are those that overlapped the stall.
          const phases = describeActiveAgentPhases(performance.now() - (Date.now() - stalledSince));
          warn(
            `[metrics] event loop blocked for at least ${blockedMs} ms; main thread stack: ` +
              `${frames.length ? frames.join(' < ') : 'unavailable'}` +
              (phases.length ? `; agent phases: ${phases.join(', ')}` : ''),
          );
        },
        thresholdMs: stallStackCaptureMs,
        warn,
      });
    } catch (error) {
      warn(`[metrics] stall stack watchdog did not start: ${(error as Error).message}`);
    }
  }

  new Gauge({
    collect() {
      this.set(http.inFlight);
    },
    help: 'Application HTTP requests with an open response.',
    name: 'lobehub_http_requests_in_flight',
    registers,
  });
  new Gauge({
    collect() {
      this.set(http.streamsInFlight);
    },
    help: 'Application HTTP responses streaming Server-Sent Events or NDJSON that have not finished.',
    name: 'lobehub_http_streams_in_flight',
    registers,
  });

  new Gauge({
    collect() {
      this.set(stalls.snapshot().recentMaxSeconds);
    },
    help: `Event loop lag max over the last complete window and the current one (${stalls.windowMs / 1000}-${(2 * stalls.windowMs) / 1000} s).`,
    name: 'lobehub_eventloop_lag_recent_max_seconds',
    registers,
  });
  new Counter({
    collect() {
      this.reset();
      this.inc(stalls.snapshot().stalls);
    },
    help: 'Event loop lag samples at or above lobehub_eventloop_stall_threshold_seconds.',
    name: 'lobehub_eventloop_stalls_total',
    registers,
  });
  new Counter({
    collect() {
      this.reset();
      this.inc(stalls.snapshot().stallSeconds);
    },
    help: 'Total lag of the samples counted in lobehub_eventloop_stalls_total.',
    name: 'lobehub_eventloop_stall_seconds_total',
    registers,
  });
  new Gauge({
    collect() {
      this.set(stalls.snapshot().stallThresholdSeconds);
    },
    help: 'Lag at which a sample counts as a stall and is logged at warn.',
    name: 'lobehub_eventloop_stall_threshold_seconds',
    registers,
  });

  new Gauge({
    collect() {
      this.set(afterTaskStats().queued);
    },
    help: 'after() tasks waiting for the response that scheduled them to finish.',
    name: 'lobehub_after_tasks_queued',
    registers,
  });
  new Gauge({
    collect() {
      this.set(afterTaskStats().running);
    },
    help: 'after() tasks running; shutdown waits for them before the process exits.',
    name: 'lobehub_after_tasks_in_flight',
    registers,
  });
  new Counter({
    collect() {
      this.reset();
      this.inc(afterTaskStats().failed);
    },
    help: 'after() tasks that threw or rejected; each is logged at error with where it was scheduled.',
    name: 'lobehub_after_tasks_failed_total',
    registers,
  });

  extend?.(registry);

  return {
    contentType: registry.contentType,
    http,
    onRequest: (request: IncomingMessage, response: ServerResponse) =>
      http.onRequest(request, response),
    render: () => registry.metrics(),
    stop() {
      stalls.stop();
      uninstallAgentLoopMetrics();
      uninstallTurnBrowserMetrics();
      uninstallAgentRuntimeHostMetrics();
      uninstallInternalServiceMetrics();
      stopObservingPools?.();
      void stackWatchdog?.stop();
      registry.clear();
    },
  };
};

export type ServerMetrics = ReturnType<typeof createServerMetrics>;
