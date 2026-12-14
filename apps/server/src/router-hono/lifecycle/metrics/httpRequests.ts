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

const KNOWN_METHODS = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT']);
const STREAM_CONTENT_TYPES = ['text/event-stream', 'application/x-ndjson'];
const STALL_LOG_LIMIT = 10;
/** A response closed before its headers were sent. */
const CLOSED_EARLY = '4xx';

export interface RequestLabels {
  method: string;
  route: string;
  status_class: string;
}

interface OpenRequest {
  method: string;
  route: string;
  startedAt: number;
  stream: boolean;
}

export interface HttpRequestMetricsOptions {
  classify: RouteClassifier;
  now?: () => number;
  /** Called once per request when it ends, with its duration in seconds. */
  observe: (labels: RequestLabels, seconds: number) => void;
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
}: HttpRequestMetricsOptions) => {
  const open = new Map<ServerResponse, OpenRequest>();
  let streams = 0;

  const onRequest = (request: IncomingMessage, response: ServerResponse) => {
    const method = request.method && KNOWN_METHODS.has(request.method) ? request.method : 'other';
    const entry: OpenRequest = {
      method,
      route: classify(request.method, request.url),
      startedAt: now(),
      stream: false,
    };
    open.set(response, entry);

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
      observe(
        {
          method,
          route: entry.route,
          status_class: response.headersSent ? statusClass(response.statusCode) : CLOSED_EARLY,
        },
        Math.max(0, now() - entry.startedAt) / 1000,
      );
    };
    response.once('close', done);
  };

  return {
    get inFlight() {
      return open.size;
    },
    /** The oldest open requests, for the stall log: `METHOD route age`. */
    oldest(limit = STALL_LOG_LIMIT) {
      const at = now();
      return [...open.values()]
        .sort((a, b) => a.startedAt - b.startedAt)
        .slice(0, limit)
        .map(
          ({ method, route, startedAt }) => `${method} ${route} ${Math.round(at - startedAt)}ms`,
        );
    },
    onRequest,
    get streamsInFlight() {
      return streams;
    },
  };
};

export type HttpRequestMetrics = ReturnType<typeof createHttpRequestMetrics>;
