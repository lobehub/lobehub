/**
 * HTTP request metrics of the application server, fed from the lifecycle's
 * `http.server.request.start` subscription, so every request Node accepts counts: route handlers,
 * pages, middleware redirects and framework assets alike.
 *
 * A request ends when its response closes (Node emits `close` after the last byte of the body is
 * flushed, and when the client disconnects or the socket is destroyed). A streamed response
 * therefore counts as in flight, and its duration runs, until the stream ends. A response closed
 * before its headers were sent (the client or the load balancer gave up) is recorded as `4xx`, the
 * nginx 499 convention; `statusCode` would still read 200 there.
 *
 * A response is a stream when its headers declare an incremental body: Server-Sent Events (chat,
 * the OpenAPI runs and responses, the subscription channels) or newline-delimited JSON. Chunked
 * encoding alone is not a signal here: Next sends most route handler and page bodies chunked.
 */
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';

import type { RouteClassifier } from './routeLabel';
import { readTraceId, type SlowRequestLog } from './slowRequests';

const KNOWN_METHODS = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT']);
const STREAM_CONTENT_TYPES = ['text/event-stream', 'application/x-ndjson'];
const STALL_LOG_LIMIT = 10;
/**
 * Procedures that hold their request open on purpose until something happens (the hetero exec
 * side waiting for steer messages or a human answer). They are in flight during almost every
 * stall, so the stall log counts them instead of listing them.
 */
export const LONG_POLL_PROCEDURES: ReadonlySet<string> = new Set([
  'aiAgent.waitHeteroSteer',
  'aiAgent.waitInterventionResponse',
]);
/** A response closed before its headers were sent. */
const CLOSED_EARLY = '4xx';

export interface RequestLabels {
  method: string;
  route: string;
  status_class: string;
}

interface OpenRequest {
  /** Waits by design: a long-poll procedure. */
  longPoll: boolean;
  method: string;
  /** tRPC procedure names, for the stall log only. */
  procedures?: string[];
  route: string;
  startedAt: number;
  stream: boolean;
}

export interface HttpRequestMetricsOptions {
  classify: RouteClassifier;
  now?: () => number;
  /** Called once per request when it ends, with its duration in seconds. */
  observe: (labels: RequestLabels, seconds: number) => void;
  /** tRPC procedure names of a request URL (`createTrpcProcedureReader`), for the stall log. */
  procedures?: (url: string | undefined) => string[] | undefined;
  slowRequests?: SlowRequestLog;
}

export const statusClass = (statusCode: number) =>
  `${Math.min(5, Math.max(1, Math.floor(statusCode / 100)))}xx`;

const isStreamContentType = (value: unknown) => {
  const type = (Array.isArray(value) ? value[0] : value)?.toString().toLowerCase();
  return !!type && STREAM_CONTENT_TYPES.some((stream) => type.startsWith(stream));
};

/**
 * Headers given to `writeHead()` directly are not visible through `getHeader()` when nothing was
 * set before, so the serialised header block is checked as well.
 */
const isStreamResponse = (response: ServerResponse) => {
  if (isStreamContentType(response.getHeader('content-type'))) return true;
  const raw = (response as ServerResponse & { _header?: string | null })._header;
  if (typeof raw !== 'string') return false;
  const match = /\r\ncontent-type:[\t ]*([^\r\n]*)/i.exec(raw);
  return !!match && isStreamContentType(match[1]);
};

type WriteHead = (
  statusCode: number,
  statusMessage?: string | OutgoingHttpHeaders,
  headers?: OutgoingHttpHeaders,
) => ServerResponse;

export const createHttpRequestMetrics = ({
  classify,
  now = () => performance.now(),
  observe,
  procedures: readProcedures,
  slowRequests,
}: HttpRequestMetricsOptions) => {
  const open = new Map<ServerResponse, OpenRequest>();
  let streams = 0;

  const onRequest = (request: IncomingMessage, response: ServerResponse) => {
    const method = request.method && KNOWN_METHODS.has(request.method) ? request.method : 'other';
    let procedures: string[] | undefined;
    try {
      procedures = readProcedures?.(request.url);
    } catch {
      procedures = undefined;
    }
    const entry: OpenRequest = {
      longPoll: !!procedures?.length && procedures.every((name) => LONG_POLL_PROCEDURES.has(name)),
      method,
      procedures,
      route: classify(request.method, request.url),
      startedAt: now(),
      stream: false,
    };
    open.set(response, entry);
    const ledger = slowRequests?.begin();
    const traceId = ledger && readTraceId(request);

    // `write()` and `end()` send implicit headers through `this.writeHead`, so this sees them too.
    const writeHead = response.writeHead as WriteHead;
    response.writeHead = function (this: ServerResponse, ...args: Parameters<WriteHead>) {
      const result = writeHead.apply(this, args);
      if (!entry.stream && open.has(response) && isStreamResponse(response)) {
        entry.stream = true;
        streams += 1;
      }
      return result;
    } as ServerResponse['writeHead'];

    const done = () => {
      if (!open.delete(response)) return;
      if (entry.stream) streams -= 1;
      const status = response.headersSent ? statusClass(response.statusCode) : CLOSED_EARLY;
      const durationMs = Math.max(0, now() - entry.startedAt);
      observe({ method, route: entry.route, status_class: status }, durationMs / 1000);
      slowRequests?.end(ledger, { ...entry, durationMs, status, traceId });
    };
    response.once('close', done);
  };

  return {
    get inFlight() {
      return open.size;
    },
    /**
     * The oldest open requests, for the stall log: `METHOD route [procedures] age`. Long polls
     * wait by design and are only counted, as a trailing `+N long polls`.
     */
    oldest(limit = STALL_LOG_LIMIT) {
      const at = now();
      const all = [...open.values()];
      const working = all.filter((entry) => !entry.longPoll);
      const listed = working
        .sort((a, b) => a.startedAt - b.startedAt)
        .slice(0, limit)
        .map(({ method, procedures, route, startedAt }) => {
          const names = procedures?.length ? ` [${procedures.join(',')}]` : '';
          return `${method} ${route}${names} ${Math.round(at - startedAt)}ms`;
        });
      const waiting = all.length - working.length;
      return waiting > 0 ? [...listed, `+${waiting} long polls`] : listed;
    },
    onRequest,
    get streamsInFlight() {
      return streams;
    },
  };
};

export type HttpRequestMetrics = ReturnType<typeof createHttpRequestMetrics>;
