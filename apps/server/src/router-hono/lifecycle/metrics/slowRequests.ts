/**
 * One JSON line per request that kept its caller waiting for `thresholdMs` or longer, with where
 * the time went, so a slow request can be explained from the log alone:
 *
 * - `loopBlockedMs`: the process was busy with other JavaScript and could not work on this request.
 * - `dbWait`: waiting for a database connection; `db`: SQL statements once connected.
 * - `redis`: commands. Each is a count, the added-up time and the longest one. Parallel calls add up
 *   to more than the request took.
 * - What these leave open is other services (S3, sign-in, models) or a client that reads slowly.
 *
 * `traceId` is the load balancer's id of the request, which its access log holds too. A load
 * balancer that waited longer than `durationMs` waited before Node saw the request.
 *
 * Only tRPC calls and reads (GET, HEAD) count, never streams or long polls: agent runs and workflows
 * take minutes by design. No user, workspace, query string or statement is written.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage } from 'node:http';

export const DEFAULT_SLOW_REQUEST_MS = 2000;
/** An outage makes every request slow; the lines beyond this many a minute are only counted. */
export const MAX_LINES_PER_MINUTE = 60;

export type RequestIo = 'db' | 'dbWait' | 'redis';

interface IoTotals {
  maxMs: number;
  ms: number;
  n: number;
}

interface RequestLedger {
  io: Partial<Record<RequestIo, IoTotals>>;
  loopBlockedMs: number;
}

export interface EndedRequest {
  durationMs: number;
  longPoll: boolean;
  method: string;
  procedures?: string[];
  route: string;
  status: string;
  stream: boolean;
  traceId?: string;
}

export interface SlowRequestLogOptions {
  /** Milliseconds the event loop was blocked since the process started. */
  loopBlockedMs: () => number;
  now?: () => number;
  /** 0 turns the log off. */
  thresholdMs: number;
  warn: (message: string) => void;
}

const TRACE_ROOT = /(?:^|;)Root=(1-[\da-f]{8}-[\da-f]{24})(?:;|$)/i;

/** The request id of an AWS load balancer, or nothing when the header is not one. */
export const readTraceId = (request: IncomingMessage) => {
  const header = request.headers?.['x-amzn-trace-id'];
  return typeof header === 'string' ? TRACE_ROOT.exec(header)?.[1] : undefined;
};

const rounded = (totals: IoTotals | undefined) =>
  totals && { maxMs: Math.round(totals.maxMs), ms: Math.round(totals.ms), n: totals.n };

export const createSlowRequestLog = ({
  loopBlockedMs,
  now = () => performance.now(),
  thresholdMs,
  warn,
}: SlowRequestLogOptions) => {
  const current = new AsyncLocalStorage<RequestLedger>();
  let windowStartedAt = -Infinity;
  let lines = 0;
  let suppressed = 0;

  const enabled = thresholdMs > 0;

  return {
    /**
     * Starts the request's account for everything its handler calls. Node emits the request to its
     * handler right after `http.server.request.start`, in the same execution, so the handler
     * inherits it.
     */
    begin(): RequestLedger | undefined {
      if (!enabled) return undefined;
      const ledger: RequestLedger = { io: {}, loopBlockedMs: loopBlockedMs() };
      current.enterWith(ledger);
      return ledger;
    },
    enabled,
    end(ledger: RequestLedger | undefined, request: EndedRequest) {
      if (!ledger || request.durationMs < thresholdMs || request.stream || request.longPoll) return;
      if (!request.procedures?.length && !['GET', 'HEAD'].includes(request.method)) return;

      const at = now();
      if (at - windowStartedAt >= 60_000) {
        windowStartedAt = at;
        lines = 0;
      }
      if (lines >= MAX_LINES_PER_MINUTE) {
        suppressed += 1;
        return;
      }
      lines += 1;
      warn(
        JSON.stringify({
          durationMs: Math.round(request.durationMs),
          event: 'http.slow_request',
          method: request.method,
          procedures: request.procedures,
          route: request.route,
          status: request.status,
          loopBlockedMs: Math.round(
            Math.min(request.durationMs, Math.max(0, loopBlockedMs() - ledger.loopBlockedMs)),
          ),
          dbWait: rounded(ledger.io.dbWait),
          db: rounded(ledger.io.db),
          redis: rounded(ledger.io.redis),
          traceId: request.traceId,
          suppressed: suppressed || undefined,
        }),
      );
      suppressed = 0;
    },
    /** Adds one call to the request the calling async context belongs to, if any. */
    record(kind: RequestIo, ms: number) {
      const io = current.getStore()?.io;
      if (!io) return;
      const totals = (io[kind] ??= { maxMs: 0, ms: 0, n: 0 });
      totals.n += 1;
      totals.ms += ms;
      if (ms > totals.maxMs) totals.maxMs = ms;
    },
  };
};

export type SlowRequestLog = ReturnType<typeof createSlowRequestLog>;
