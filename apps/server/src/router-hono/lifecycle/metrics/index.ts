/**
 * Prometheus metrics of the server, served by the Kubernetes lifecycle at `:9090/metrics`. The
 * metric names and labels are shared with admin, dc, ops and Market.
 *
 * - @prometheus-io/client's default process metrics: CPU, memory, heap, GC (`nodejs_gc_duration_seconds`),
 *   handles and `nodejs_eventloop_lag_*`.
 * - `lobehub_eventloop_*`: event loop stalls, see `eventLoopStalls.ts`.
 * - `lobehub_http_*`: requests and streams in flight and request duration, see `httpRequests.ts`.
 * - whatever `extend` registers, such as the hosted build's database pool metrics.
 *
 * Nothing here does I/O on the request path; labels carry no user, workspace or model.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';

import { createEventLoopStalls, DEFAULT_STALL_THRESHOLD_MS } from './eventLoopStalls';
import { createHttpRequestMetrics } from './httpRequests';
import { createRouteClassifier } from './routeLabel';

/** Up to 30 minutes: chat replies and agent runs stream for a long time. */
export const HTTP_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800,
];

export interface ServerMetricsOptions {
  extend?: (registry: Registry) => void;
  /** Route templates for the `route` label; see `routeLabel.ts`. */
  routeTemplates: Iterable<string>;
  stallThresholdMs?: number;
  trpcRouters?: Record<string, readonly string[]>;
  warn: (message: string) => void;
}

export const createServerMetrics = ({
  extend,
  routeTemplates,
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
  const http = createHttpRequestMetrics({
    classify: createRouteClassifier(routeTemplates, { trpcRouters }),
    observe: (labels, seconds) => duration.observe(labels, seconds),
  });
  const stalls = createEventLoopStalls({
    inFlight: () => http.oldest(),
    stallThresholdMs,
    warn,
  });
  stalls.start();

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

  extend?.(registry);

  return {
    contentType: registry.contentType,
    http,
    onRequest: (request: IncomingMessage, response: ServerResponse) =>
      http.onRequest(request, response),
    render: () => registry.metrics(),
    stop() {
      stalls.stop();
      registry.clear();
    },
  };
};

export type ServerMetrics = ReturnType<typeof createServerMetrics>;
