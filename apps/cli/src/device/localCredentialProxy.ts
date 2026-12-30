import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

import type {
  AgentRunAntigravityOAuthLocalProxySecret,
  AgentRunClaudeOAuthLocalProxySecret,
  AgentRunCodexChatGPTLocalProxySecret,
} from '@lobechat/types';

import {
  createManagedAntigravityTokenRenewer,
  DEFAULT_BLOCKING_RENEW_WINDOW_MS,
  DEFAULT_MAX_REPLAYABLE_BODY_BYTES,
  DEFAULT_PROACTIVE_RENEW_WINDOW_MS,
  DEFAULT_REACTIVE_RENEW_COOLDOWN_MS,
  LocalProxyRenewalFatalError,
  type LocalProxyRenewContext,
  type LocalProxyRenewedToken,
  type LocalProxyRenewFn,
  MANAGED_RENEW_RUN_CREDENTIAL_PATH,
  readReplayableBody,
  RENEWABLE_PLACEHOLDER_LIFETIME_MS,
  type ReplayableRequestBody,
} from './localCredentialProxyRenewal';

export {
  LocalProxyRenewalFatalError,
  type LocalProxyRenewContext,
  type LocalProxyRenewedToken,
  type LocalProxyRenewFn,
  MANAGED_RENEW_RUN_CREDENTIAL_PATH,
  RENEWABLE_PLACEHOLDER_LIFETIME_MS,
};

/** The beta flag Anthropic requires on requests authenticated with a Claude OAuth token. */
export const ANTHROPIC_OAUTH_BETA = 'oauth-2025-04-20';

/** Default concurrent upstream `/v1/messages` cap per coding-plan account on a Brain node. */
export const DEFAULT_LOCAL_PROXY_MAX_CONCURRENCY = 2;

const MAX_LOCAL_PROXY_CONCURRENCY = 16;
const DEFAULT_QUEUE_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_QUEUED_PER_ACCOUNT = 8;
const DEFAULT_RATE_LIMIT_REPORT_INTERVAL_MS = 60_000;
const URGENT_RATE_LIMIT_REPORT_INTERVAL_MS = 10_000;
const RATE_LIMIT_REPORT_TIMEOUT_MS = 10_000;
const MAX_RATE_LIMIT_THROTTLE_ENTRIES = 1024;
const RATE_LIMIT_USAGE_PATH = '/api/agent/cc-bundle-relay/usage';
const UNIFIED_RATE_LIMIT_PREFIX = 'anthropic-ratelimit-unified';
const MAX_RATE_LIMIT_STATUS_LENGTH = 64;

const DEFAULT_ANTHROPIC_UPSTREAM = 'https://api.anthropic.com';

/** The only upstream paths a proxied Claude Code run may reach; everything else is 404. */
const ALLOWED_ANTHROPIC_PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens']);

/** Paths subject to the per-account upstream concurrency gate. */
const GATED_ANTHROPIC_PATHS = new Set(['/v1/messages']);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** ChatGPT's Codex backend, the upstream a ChatGPT-login Codex run talks to. */
export const DEFAULT_CODEX_CHATGPT_UPSTREAM = 'https://chatgpt.com/backend-api/codex';

/** Paths (below the provider `base_url`) a proxied Codex run may reach, with their methods. */
const ALLOWED_CODEX_ROUTES: Record<string, ReadonlySet<string>> = {
  '/models': new Set(['GET']),
  '/responses': new Set(['POST']),
  '/responses/compact': new Set(['POST']),
};
const GATED_CODEX_PATHS = new Set(['/responses']);

/** Cloud Code, the upstream `agy` talks to on a Google login (`CLOUD_CODE_URL` overrides it). */
export const DEFAULT_ANTIGRAVITY_CLOUD_CODE_UPSTREAM = 'https://daily-cloudcode-pa.googleapis.com';

/** Cloud Code's internal RPC surface (`/v1internal:<method>`); anything else is 404. */
const ANTIGRAVITY_RPC_PATH = /^\/v1internal:[A-Za-z]+$/;
const GATED_ANTIGRAVITY_RPCS = new Set([
  '/v1internal:generateContent',
  '/v1internal:streamGenerateContent',
]);

/**
 * Request headers never forwarded upstream: the ephemeral run token, any API
 * key header, hop-by-hop headers, and proxy/edge headers.
 */
const DROPPED_REQUEST_HEADERS = new Set([
  'authorization',
  'connection',
  'content-length',
  'cookie',
  'forwarded',
  'host',
  'keep-alive',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-api-key',
  'x-goog-api-key',
  'x-real-ip',
]);
const DROPPED_REQUEST_PREFIXES = ['cf-', 'x-forwarded-', 'x-vercel-'];

/**
 * Response headers not forwarded back: hop-by-hop headers and the decoded
 * content-encoding/content-length. Everything else (`content-type`,
 * `anthropic-ratelimit-*`, `retry-after`, etc.) passes through unchanged.
 */
const DROPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'set-cookie',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export interface LocalProxyRateLimitWindow {
  resetsAt: string | null;
  utilization: number;
}

export interface LocalProxyUnifiedRateLimit {
  fiveHour: LocalProxyRateLimitWindow | null;
  sevenDay: LocalProxyRateLimitWindow | null;
  status: string | null;
}

export interface LocalProxyRateLimitEvent {
  accountKey: string;
  rateLimit?: LocalProxyUnifiedRateLimit;
  upstreamStatus: number;
}

interface QueuedWaiter {
  cancel: (reason: 'aborted' | 'timeout') => void;
  grant: (release: () => void) => void;
}

interface AccountBucket {
  inFlight: number;
  queue: QueuedWaiter[];
}

export interface AcquireGateOptions {
  limit: number;
  maxQueued: number;
  queueTimeoutMs: number;
  signal: AbortSignal;
}

export type AcquireGateResult =
  | { ok: false; reason: 'aborted' | 'queue_full' | 'queue_timeout' }
  | { ok: true; release: () => void };

export interface AccountConcurrencyGate {
  acquire: (key: string, options: AcquireGateOptions) => Promise<AcquireGateResult>;
  inFlight: (key: string) => number;
  queued: (key: string) => number;
}

/**
 * Process-wide per-account queueing semaphore. Bounds simultaneous upstream
 * `/v1/messages` streams per account across parallel threads on the same Brain
 * while queueing short bursts FIFO instead of immediately failing the 3rd call.
 */
export function createAccountConcurrencyGate(): AccountConcurrencyGate {
  const buckets = new Map<string, AccountBucket>();

  const pruneIfEmpty = (key: string, bucket: AccountBucket) => {
    if (bucket.inFlight === 0 && bucket.queue.length === 0) {
      buckets.delete(key);
    }
  };

  const makeRelease = (key: string, bucket: AccountBucket): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = bucket.queue.shift();
      if (next) {
        // Transfer the slot directly to the next queued waiter without dropping `inFlight`.
        next.grant(makeRelease(key, bucket));
        return;
      }
      bucket.inFlight = Math.max(0, bucket.inFlight - 1);
      pruneIfEmpty(key, bucket);
    };
  };

  return {
    acquire: (key, options) => {
      if (options.signal.aborted) {
        return Promise.resolve({ ok: false, reason: 'aborted' });
      }
      const limit = Math.max(1, Math.min(MAX_LOCAL_PROXY_CONCURRENCY, Math.floor(options.limit)));
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { inFlight: 0, queue: [] };
        buckets.set(key, bucket);
      }
      if (bucket.inFlight < limit) {
        bucket.inFlight += 1;
        return Promise.resolve({ ok: true, release: makeRelease(key, bucket) });
      }
      if (bucket.queue.length >= options.maxQueued) {
        return Promise.resolve({ ok: false, reason: 'queue_full' });
      }

      return new Promise<AcquireGateResult>((resolve) => {
        let settled = false;
        const waiter: QueuedWaiter = {
          cancel: (reason) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve({
              ok: false,
              reason: reason === 'timeout' ? 'queue_timeout' : 'aborted',
            });
          },
          grant: (release) => {
            if (settled) {
              release();
              return;
            }
            settled = true;
            cleanup();
            resolve({ ok: true, release });
          },
        };

        const removeWaiter = () => {
          const idx = bucket.queue.indexOf(waiter);
          if (idx !== -1) bucket.queue.splice(idx, 1);
          pruneIfEmpty(key, bucket);
        };

        const onAbort = () => {
          removeWaiter();
          waiter.cancel('aborted');
        };

        const timer =
          options.queueTimeoutMs > 0
            ? setTimeout(() => {
                removeWaiter();
                waiter.cancel('timeout');
              }, options.queueTimeoutMs)
            : undefined;
        timer?.unref?.();

        const cleanup = () => {
          if (timer) clearTimeout(timer);
          options.signal.removeEventListener('abort', onAbort);
        };

        options.signal.addEventListener('abort', onAbort, { once: true });
        bucket.queue.push(waiter);
      });
    },
    inFlight: (key) => buckets.get(key)?.inFlight ?? 0,
    queued: (key) => buckets.get(key)?.queue.length ?? 0,
  };
}

const defaultConcurrencyGate = createAccountConcurrencyGate();

interface ThrottleRecord {
  lastNormalAt?: number;
  lastUrgentAt?: number;
}

const rateLimitThrottleState = new Map<string, ThrottleRecord>();

/** Reset shared rate-limit telemetry throttle state (tests). */
export function resetLocalProxyTelemetryState(): void {
  rateLimitThrottleState.clear();
}

const parseUtilization = (value: string | null): number | undefined => {
  if (value == null || value.trim() === '') return undefined;
  const num = Number(value.trim());
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.min(num, 1);
};

const parseResetTime = (value: string | null): string | null => {
  const raw = value?.trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const num = Number(raw);
    const ms = num < 1e12 ? num * 1000 : num;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
};

const parseWindow = (headers: Headers, window: '5h' | '7d'): LocalProxyRateLimitWindow | null => {
  const utilization = parseUtilization(
    headers.get(`${UNIFIED_RATE_LIMIT_PREFIX}-${window}-utilization`),
  );
  if (utilization === undefined) return null;
  return {
    resetsAt: parseResetTime(headers.get(`${UNIFIED_RATE_LIMIT_PREFIX}-${window}-reset`)),
    utilization,
  };
};

/**
 * Parse Anthropic's `anthropic-ratelimit-unified-*` headers from an upstream
 * Messages response. Returns `undefined` when none of those headers are present.
 */
export function parseUnifiedRateLimitHeaders(
  headers: Headers,
): LocalProxyUnifiedRateLimit | undefined {
  const fiveHour = parseWindow(headers, '5h');
  const sevenDay = parseWindow(headers, '7d');
  const rawStatus = headers.get(`${UNIFIED_RATE_LIMIT_PREFIX}-status`)?.trim();
  const status = rawStatus ? rawStatus.slice(0, MAX_RATE_LIMIT_STATUS_LENGTH) : null;
  if (!fiveHour && !sevenDay && !status) return undefined;
  return { fiveHour, sevenDay, status };
}

const shouldEmitRateLimitReport = (
  accountKey: string,
  urgent: boolean,
  nowMs: number,
  normalIntervalMs: number,
): boolean => {
  let rec = rateLimitThrottleState.get(accountKey);
  if (rec) {
    const last = urgent ? rec.lastUrgentAt : rec.lastNormalAt;
    const minGap = urgent
      ? Math.min(URGENT_RATE_LIMIT_REPORT_INTERVAL_MS, normalIntervalMs)
      : normalIntervalMs;
    if (last !== undefined && nowMs - last < minGap) return false;
    // Promote LRU entry.
    rateLimitThrottleState.delete(accountKey);
  } else {
    if (rateLimitThrottleState.size >= MAX_RATE_LIMIT_THROTTLE_ENTRIES) {
      const oldest = rateLimitThrottleState.keys().next().value;
      if (oldest !== undefined) rateLimitThrottleState.delete(oldest);
    }
    rec = {};
  }
  if (urgent) rec.lastUrgentAt = nowMs;
  else rec.lastNormalAt = nowMs;
  rateLimitThrottleState.set(accountKey, rec);
  return true;
};

export interface LocalCredentialProxyHandle {
  /** Ephemeral `http://127.0.0.1:<port>` base URL handed to the child CLI. */
  baseUrl: string;
  /** Stop accepting requests, abort in-flight upstream calls, and clear secrets from memory. */
  close: () => Promise<void>;
  /** True when the proxy can renew its upstream access token mid-run. */
  renewable?: boolean;
  /** Random per-run bearer token handed to the child CLI as `ANTHROPIC_AUTH_TOKEN`. */
  runToken: string;
}

export interface StartLocalCredentialProxyOptions {
  /** Block a request on renewal once this close to upstream expiry (defaults to 2m). */
  blockingRenewWindowMs?: number;
  /** Injectable per-account concurrency gate (tests). Defaults to the process-wide shared gate. */
  concurrencyGate?: AccountConcurrencyGate;
  /** Injectable `fetch` implementation (tests). Defaults to global `fetch`. */
  fetch?: typeof fetch;
  /** Managed device live JWT getter used for mid-run upstream token renewal; never the child JWT. */
  getManagedAuthToken?: () => string | undefined;
  /** Maximum queued `/v1/messages` requests per account before returning 429. Defaults to 8. */
  maxQueued?: number;
  /** Maximum request body buffered in memory for transparent 401 replay (defaults to 4 MiB). */
  maxReplayableBodyBytes?: number;
  /** Injectable clock (tests). Defaults to `Date.now`. */
  now?: () => number;
  /** Optional observer called when a rate-limit or upstream 401 report fires (tests/logging). */
  onRateLimitReport?: (event: LocalProxyRateLimitEvent) => void | Promise<void>;
  /** Active operation ID, sent to the managed renewal endpoint so the server verifies the run. */
  operationId?: string;
  /** Start background renewal once this close to upstream expiry (defaults to 10m). */
  proactiveRenewWindowMs?: number;
  /** Maximum ms a queued `/v1/messages` request waits for a concurrency slot. Defaults to 30s. */
  queueTimeoutMs?: number;
  /** Minimum ms between non-urgent rate-limit reports per account. Defaults to 60s. */
  rateLimitReportIntervalMs?: number;
  /** Minimum ms between reactive upstream-401 renewal attempts (defaults to 15s). */
  reactiveRenewCooldownMs?: number;
  /** Injectable mid-run renewal callback (tests). Overrides the managed HTTP renewer when set. */
  renewToken?: LocalProxyRenewFn;
  /** Run's `hetero-operation` JWT used to authenticate rate-limit reports back to LobeHub. */
  reportAuthToken?: string;
  /** LobeHub server origin for rate-limit telemetry (`POST /api/agent/cc-bundle-relay/usage`). */
  reportServerUrl?: string;
}

const activeProxies = new Set<LocalCredentialProxyHandle>();

/** Close every active loopback credential proxy (e.g. during `lh connect` shutdown). */
export async function closeAllLocalCredentialProxies(): Promise<void> {
  const handles = [...activeProxies];
  await Promise.allSettled(handles.map((handle) => handle.close()));
}

/**
 * Validate an optional upstream base URL override: HTTPS in production, or
 * loopback HTTP for tests. Refuses embedded credentials, query strings, and
 * hashes so arbitrary internal hosts cannot be targeted.
 */
export function isValidLocalProxyUpstreamBaseUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash) return false;
  return (
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  );
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();
const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

const sendAnthropicError = (
  res: ServerResponse,
  status: number,
  type: string,
  message: string,
  extraHeaders?: Record<string, string>,
) => {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify({ error: { message, type }, type: 'error' });
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    'content-type': 'application/json',
    ...extraHeaders,
  });
  res.end(body);
};

const extractRunBearerToken = (req: IncomingMessage): string | undefined => {
  const rawAuth = req.headers.authorization;
  if (typeof rawAuth !== 'string' || !rawAuth.startsWith('Bearer ')) return undefined;
  // Reject mixed auth headers (`x-api-key` alongside `Authorization: Bearer`).
  if (req.headers['x-api-key'] !== undefined) return undefined;
  const token = rawAuth.slice('Bearer '.length).trim();
  return token || undefined;
};

const mergeAnthropicBeta = (value: string | string[] | undefined): string => {
  const raw = Array.isArray(value) ? value.join(',') : (value ?? '');
  const flags = raw
    .split(',')
    .map((flag) => flag.trim())
    .filter(Boolean);
  return flags.includes(ANTHROPIC_OAUTH_BETA)
    ? flags.join(',')
    : [...flags, ANTHROPIC_OAUTH_BETA].join(',');
};

const buildUpstreamHeaders = (req: IncomingMessage, oauthToken: string): Headers => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const key = name.toLowerCase();
    if (DROPPED_REQUEST_HEADERS.has(key)) continue;
    if (DROPPED_REQUEST_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }
  headers.set('authorization', `Bearer ${oauthToken}`);
  headers.set('anthropic-beta', mergeAnthropicBeta(req.headers['anthropic-beta']));
  return headers;
};

const writeChunk = (res: ServerResponse, chunk: Uint8Array): Promise<void> =>
  new Promise((resolve, reject) => {
    if (res.destroyed || res.writableEnded) {
      resolve();
      return;
    }
    const ok = res.write(chunk);
    if (ok) {
      resolve();
      return;
    }
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
  });

const normalizeMaxConcurrency = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return DEFAULT_LOCAL_PROXY_MAX_CONCURRENCY;
  }
  return Math.min(MAX_LOCAL_PROXY_CONCURRENCY, Math.floor(value));
};

type ProxyErrorKind = 'auth' | 'invalid' | 'not_found' | 'rate_limit' | 'upstream';

type ProxyErrorWriter = (
  res: ServerResponse,
  status: number,
  kind: ProxyErrorKind,
  message: string,
  extraHeaders?: Record<string, string>,
) => void;

const ANTHROPIC_ERROR_TYPES: Record<ProxyErrorKind, string> = {
  auth: 'authentication_error',
  invalid: 'invalid_request_error',
  not_found: 'not_found_error',
  rate_limit: 'rate_limit_error',
  upstream: 'api_error',
};

const writeJsonError = (
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
) => {
  if (res.writableEnded || res.destroyed) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    'content-type': 'application/json',
    ...extraHeaders,
  });
  res.end(text);
};

const anthropicErrorWriter: ProxyErrorWriter = (res, status, kind, message, extra) =>
  sendAnthropicError(res, status, ANTHROPIC_ERROR_TYPES[kind], message, extra);

const OPENAI_ERROR_TYPES: Record<ProxyErrorKind, string> = {
  auth: 'invalid_request_error',
  invalid: 'invalid_request_error',
  not_found: 'invalid_request_error',
  rate_limit: 'rate_limit_exceeded',
  upstream: 'server_error',
};

const openAIErrorWriter: ProxyErrorWriter = (res, status, kind, message, extra) =>
  writeJsonError(
    res,
    status,
    { error: { code: null, message, type: OPENAI_ERROR_TYPES[kind] } },
    extra,
  );

const GOOGLE_ERROR_STATUS: Record<ProxyErrorKind, string> = {
  auth: 'UNAUTHENTICATED',
  invalid: 'INVALID_ARGUMENT',
  not_found: 'NOT_FOUND',
  rate_limit: 'RESOURCE_EXHAUSTED',
  upstream: 'UNAVAILABLE',
};

const googleErrorWriter: ProxyErrorWriter = (res, status, kind, message, extra) =>
  writeJsonError(
    res,
    status,
    { error: { code: status, message, status: GOOGLE_ERROR_STATUS[kind] } },
    extra,
  );

/** Copy the child's request headers minus the dropped ones, then apply `inject`. */
const forwardHeaders = (req: IncomingMessage, inject: Record<string, string>): Headers => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const key = name.toLowerCase();
    if (DROPPED_REQUEST_HEADERS.has(key)) continue;
    if (DROPPED_REQUEST_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }
  for (const [name, value] of Object.entries(inject)) headers.set(name, value);
  return headers;
};

/** How a request path maps onto the upstream: refused, or forwarded (optionally gated). */
type ProxyRoute = { gated: boolean; kind: 'forward' } | { kind: 'method' } | { kind: 'missing' };

/** What one provider's loopback proxy needs beyond the shared per-run machinery. */
interface LoopbackProxyProfile {
  accountKey: string;
  buildUpstreamHeaders: (req: IncomingMessage, token: string) => Headers;
  expiresAtMs: number;
  maxConcurrency: number;
  onUpstreamResponse?: (status: number, headers: Headers) => void;
  /** Optional mid-run upstream token renewer (e.g. short-lived Google OAuth access tokens). */
  renew?: LocalProxyRenewFn;
  route: (method: string, pathname: string) => ProxyRoute;
  sendError: ProxyErrorWriter;
  token: string;
  /** Human-readable name of the upstream, for the 502 message. */
  upstreamName: string;
  upstreamOrigin: string;
}

interface ParsedProxySecret {
  accountKey: string;
  expiresAtMs: number;
  maxConcurrency: number;
  token: string;
  upstreamOrigin: string;
}

/** Validate the fields every local-proxy secret shares; throws a message safe to show. */
const parseProxySecret = (
  secret: {
    accountKey?: unknown;
    expiresAt?: unknown;
    maxConcurrency?: unknown;
    token?: unknown;
    upstreamBaseUrl?: unknown;
  },
  { defaultUpstream, label, now }: { defaultUpstream: string; label: string; now: number },
): ParsedProxySecret => {
  const token = typeof secret.token === 'string' ? secret.token.trim() : '';
  const expiresAtMs =
    typeof secret.expiresAt === 'string' ? Date.parse(secret.expiresAt) : Number.NaN;
  if (!token || Number.isNaN(expiresAtMs)) {
    throw new Error(`The ${label} credential LobeHub sent for this run is malformed.`);
  }
  if (
    secret.upstreamBaseUrl !== undefined &&
    !isValidLocalProxyUpstreamBaseUrl(secret.upstreamBaseUrl)
  ) {
    throw new Error(
      `The ${label} credential LobeHub sent for this run has an invalid upstream URL.`,
    );
  }
  if (expiresAtMs <= now) {
    throw new Error(
      `The ${label} credential LobeHub sent for this run expired at ${new Date(expiresAtMs).toISOString()}. Contact the LobeHub team to renew it.`,
    );
  }
  return {
    accountKey:
      typeof secret.accountKey === 'string' && secret.accountKey.trim()
        ? secret.accountKey.trim()
        : `tok:${sha256Hex(token)}`,
    expiresAtMs,
    maxConcurrency: normalizeMaxConcurrency(secret.maxConcurrency),
    token,
    upstreamOrigin: ((secret.upstreamBaseUrl as string | undefined) ?? defaultUpstream).replace(
      /\/+$/,
      '',
    ),
  };
};

/**
 * The shared per-run loopback server: verifies the run token in constant time, enforces expiry
 * and the profile's path allowlist, gates upstream calls per account, swaps the run token for the
 * real one and streams the upstream response back. The real token lives only in this closure.
 */
async function startLoopbackCredentialProxy(
  profile: LoopbackProxyProfile,
  options: StartLocalCredentialProxyOptions,
): Promise<LocalCredentialProxyHandle> {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const concurrencyGate = options.concurrencyGate ?? defaultConcurrencyGate;
  const queueTimeoutMs = options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS;
  const maxQueued = options.maxQueued ?? DEFAULT_MAX_QUEUED_PER_ACCOUNT;
  const proactiveRenewWindowMs =
    options.proactiveRenewWindowMs ?? DEFAULT_PROACTIVE_RENEW_WINDOW_MS;
  const blockingRenewWindowMs = options.blockingRenewWindowMs ?? DEFAULT_BLOCKING_RENEW_WINDOW_MS;
  const reactiveRenewCooldownMs =
    options.reactiveRenewCooldownMs ?? DEFAULT_REACTIVE_RENEW_COOLDOWN_MS;
  const maxReplayableBodyBytes =
    options.maxReplayableBodyBytes ?? DEFAULT_MAX_REPLAYABLE_BODY_BYTES;
  const { accountKey, maxConcurrency, renew, sendError, upstreamOrigin } = profile;

  let upstreamToken: string | undefined = profile.token;
  let currentExpiresAtMs = profile.expiresAtMs;
  const runToken = randomBytes(32).toString('base64url');
  let expectedRunTokenHash: Buffer | undefined = sha256(runToken);
  let closed = false;
  let renewalFatal = false;
  let lastReactiveRenewAt = Number.NEGATIVE_INFINITY;
  let inFlightRenewal: Promise<boolean> | undefined;
  let renewalController: AbortController | undefined;
  const inFlight = new Set<AbortController>();

  const runRenewal = (forceRefresh: boolean): Promise<boolean> => {
    if (closed || !renew || renewalFatal) return Promise.resolve(false);
    if (inFlightRenewal) return inFlightRenewal;

    const controller = new AbortController();
    renewalController = controller;
    const previousExpiresAt = new Date(currentExpiresAtMs).toISOString();

    const task = (async () => {
      try {
        const next = await renew({
          forceRefresh,
          previousExpiresAt,
          signal: controller.signal,
        });
        if (closed || !next) return false;
        const nextToken = next.token.trim();
        const nextExpiresAtMs = Date.parse(next.expiresAt);
        if (!nextToken || Number.isNaN(nextExpiresAtMs) || nextExpiresAtMs <= now()) {
          return false;
        }
        upstreamToken = nextToken;
        currentExpiresAtMs = nextExpiresAtMs;
        return true;
      } catch (err) {
        if (err instanceof LocalProxyRenewalFatalError) {
          renewalFatal = true;
        }
        return false;
      } finally {
        if (renewalController === controller) renewalController = undefined;
        if (inFlightRenewal === task) inFlightRenewal = undefined;
      }
    })();

    inFlightRenewal = task;
    return task;
  };

  /** Refresh proactively in background, or block when near/past expiry. */
  const ensureFreshToken = async (): Promise<void> => {
    if (!renew || renewalFatal || closed) return;
    const remaining = currentExpiresAtMs - now();
    if (remaining <= blockingRenewWindowMs) {
      await runRenewal(false);
    } else if (remaining <= proactiveRenewWindowMs) {
      void runRenewal(false);
    }
  };

  /** Refresh after an upstream 401, coalescing with any in-flight refresh. */
  const renewAfterUnauthorized = async (rejectedToken: string): Promise<boolean> => {
    if (!renew || renewalFatal || closed) return false;
    if (inFlightRenewal) {
      await inFlightRenewal;
      if (closed) return false;
      if (upstreamToken && upstreamToken !== rejectedToken) return true;
    }
    const ts = now();
    if (ts - lastReactiveRenewAt < reactiveRenewCooldownMs) return false;
    lastReactiveRenewAt = ts;
    const renewed = await runRenewal(true);
    return renewed && !closed && !!upstreamToken && upstreamToken !== rejectedToken;
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    // Prevent an abrupt child disconnect from surfacing as an unhandled stream error.
    req.on('error', () => {});
    res.on('error', () => {});

    if (closed || !upstreamToken || !expectedRunTokenHash) {
      sendError(res, 401, 'auth', 'This LobeHub run has ended; its token no longer works.');
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendError(res, 400, 'invalid', 'Malformed request URL.');
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const route = profile.route(method, url.pathname);
    if (route.kind === 'missing') {
      sendError(res, 404, 'not_found', 'Not found');
      return;
    }
    if (route.kind === 'method') {
      sendError(res, 405, 'invalid', 'Method not allowed');
      return;
    }

    const presented = extractRunBearerToken(req);
    if (!presented || !timingSafeEqual(sha256(presented), expectedRunTokenHash)) {
      sendError(res, 401, 'auth', 'Invalid LobeHub run token.');
      return;
    }

    let attemptedRenewal = false;
    const ensureFreshOnce = async () => {
      if (attemptedRenewal) return;
      const remaining = currentExpiresAtMs - now();
      if (remaining <= proactiveRenewWindowMs) attemptedRenewal = true;
      await ensureFreshToken();
    };

    await ensureFreshOnce();
    if (closed || !upstreamToken || res.destroyed) return;
    if (now() >= currentExpiresAtMs) {
      sendError(res, 401, 'auth', 'This LobeHub run credential has expired.');
      return;
    }

    const controller = new AbortController();
    inFlight.add(controller);
    const onClientClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClientClose);

    let releaseSlot: (() => void) | undefined;
    try {
      if (route.gated) {
        const acquired = await concurrencyGate.acquire(accountKey, {
          limit: maxConcurrency,
          maxQueued,
          queueTimeoutMs,
          signal: controller.signal,
        });
        if (!acquired.ok) {
          if (acquired.reason !== 'aborted' && !closed && !res.destroyed) {
            sendError(
              res,
              429,
              'rate_limit',
              'Too many concurrent requests on this coding plan account; retry shortly.',
              { 'retry-after': '5' },
            );
          }
          return;
        }
        releaseSlot = acquired.release;
      }

      // Re-check liveness and expiry in case the request waited in the concurrency queue.
      await ensureFreshOnce();
      if (closed || !upstreamToken || res.destroyed || controller.signal.aborted) return;
      if (now() >= currentExpiresAtMs) {
        sendError(res, 401, 'auth', 'This LobeHub run credential has expired.');
        return;
      }

      const hasBody = method !== 'GET' && method !== 'HEAD';
      let bodyData: ReplayableRequestBody | undefined;
      if (hasBody && renew) {
        bodyData = await readReplayableBody(req, maxReplayableBodyBytes, controller.signal);
        if (closed || !upstreamToken || res.destroyed || controller.signal.aborted) return;
      }

      const targetUrl = `${upstreamOrigin}${url.pathname}${url.search}`;
      const sendUpstream = (token: string, attemptBody: ReplayableRequestBody | undefined) => {
        const bodyInit = !hasBody
          ? {}
          : attemptBody?.buffered
            ? { body: new Uint8Array(attemptBody.body) }
            : {
                body: Readable.toWeb(
                  attemptBody ? attemptBody.stream : req,
                ) as unknown as RequestInit['body'],
                duplex: 'half' as const,
              };
        return fetchImpl(targetUrl, {
          ...bodyInit,
          headers: profile.buildUpstreamHeaders(req, token),
          method,
          signal: controller.signal,
        } as RequestInit);
      };

      const firstToken = upstreamToken;
      let upstream = await sendUpstream(firstToken, bodyData);

      if (upstream.status === 401 && renew && !closed && !res.destroyed) {
        const refreshed = await renewAfterUnauthorized(firstToken);
        const canReplay = !hasBody || bodyData?.buffered === true;
        if (refreshed && canReplay && upstreamToken && !closed && !res.destroyed) {
          await upstream.body?.cancel().catch(() => {});
          upstream = await sendUpstream(upstreamToken, bodyData);
        }
      }
      // Drop any buffered request body before streaming the upstream response back.
      bodyData = undefined;

      profile.onUpstreamResponse?.(upstream.status, upstream.headers);

      if (closed || res.destroyed) {
        await upstream.body?.cancel().catch(() => {});
        return;
      }

      const outHeaders: Record<string, string | string[]> = {};
      for (const [name, value] of upstream.headers) {
        if (DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) continue;
        outHeaders[name] = value;
      }
      res.writeHead(upstream.status, outHeaders);
      res.flushHeaders();

      if (!upstream.body) {
        res.end();
        return;
      }

      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (closed || res.destroyed) {
            await reader.cancel().catch(() => {});
            break;
          }
          if (value && value.byteLength > 0) {
            await writeChunk(res, value);
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (!res.writableEnded && !res.destroyed) res.end();
    } catch {
      if (controller.signal.aborted || closed || res.destroyed) return;
      if (!res.headersSent) {
        sendError(
          res,
          502,
          'upstream',
          `The local credential proxy could not reach ${profile.upstreamName}.`,
        );
      } else if (!res.writableEnded) {
        res.destroy();
      }
    } finally {
      releaseSlot?.();
      res.off('close', onClientClose);
      inFlight.delete(controller);
    }
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });

  const address = server.address() as AddressInfo | null;
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind local credential proxy to 127.0.0.1.');
  }

  let closePromise: Promise<void> | undefined;
  const handle: LocalCredentialProxyHandle = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => {
      if (closePromise) return closePromise;
      closed = true;
      upstreamToken = undefined;
      expectedRunTokenHash = undefined;
      renewalController?.abort();
      renewalController = undefined;
      activeProxies.delete(handle);
      for (const controller of inFlight) controller.abort();
      inFlight.clear();
      closePromise = new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      return closePromise;
    },
    ...(renew ? { renewable: true } : {}),
    runToken,
  };

  activeProxies.add(handle);
  return handle;
}

/**
 * Start an ephemeral per-run loopback (`127.0.0.1`) credential-injecting proxy
 * inside `lh connect`.
 *
 * The real OAuth token stays strictly in this process's closure memory and is
 * never written to disk or passed into the child CLI's environment. The child
 * receives only `runToken` (`ANTHROPIC_AUTH_TOKEN`) and `baseUrl`
 * (`ANTHROPIC_BASE_URL`); every request is verified in constant time, checked
 * against `expiresAt` and the allowed Messages API paths, gated by a shared
 * per-account concurrency semaphore (default 2), stripped of its ephemeral
 * bearer token, injected with the real OAuth token + OAuth beta header, and
 * sent directly upstream from this host's own egress IP. Upstream unified
 * rate-limit headers and 401s are asynchronously reported back to LobeHub when
 * enabled.
 */
export async function startClaudeOAuthLocalProxy(
  secret: AgentRunClaudeOAuthLocalProxySecret,
  options: StartLocalCredentialProxyOptions = {},
): Promise<LocalCredentialProxyHandle> {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const rateLimitReportIntervalMs =
    options.rateLimitReportIntervalMs ?? DEFAULT_RATE_LIMIT_REPORT_INTERVAL_MS;
  const parsed = parseProxySecret(secret, {
    defaultUpstream: DEFAULT_ANTHROPIC_UPSTREAM,
    label: 'Claude Code',
    now: now(),
  });
  const { accountKey } = parsed;
  const reportEndpoint =
    secret.reportRateLimit &&
    options.reportServerUrl &&
    options.reportAuthToken &&
    isValidLocalProxyUpstreamBaseUrl(options.reportServerUrl)
      ? `${options.reportServerUrl.replace(/\/+$/, '')}${RATE_LIMIT_USAGE_PATH}`
      : undefined;
  const reportAuthToken = options.reportAuthToken?.trim();

  const maybeReportRateLimit = (upstreamStatus: number, headers: Headers) => {
    const rateLimit = parseUnifiedRateLimitHeaders(headers);
    const isUnauthorized = upstreamStatus === 401;
    if (!rateLimit && !isUnauthorized) return;
    if (!reportEndpoint && !options.onRateLimitReport) return;

    const urgent = isUnauthorized || rateLimit?.status === 'rejected';
    if (!shouldEmitRateLimitReport(accountKey, urgent, now(), rateLimitReportIntervalMs)) return;

    const event: LocalProxyRateLimitEvent = {
      accountKey,
      ...(rateLimit ? { rateLimit } : {}),
      upstreamStatus,
    };

    if (options.onRateLimitReport) {
      void Promise.resolve(options.onRateLimitReport(event)).catch(() => {});
    }

    if (reportEndpoint && reportAuthToken) {
      const payload = {
        ...rateLimit,
        ...(isUnauthorized ? { upstreamStatus: 401 } : {}),
      };
      void fetchImpl(reportEndpoint, {
        body: JSON.stringify(payload),
        headers: {
          'Authorization': `Bearer ${reportAuthToken}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
        signal: AbortSignal.timeout(RATE_LIMIT_REPORT_TIMEOUT_MS),
      })
        .then((r) => r.body?.cancel().catch(() => {}))
        .catch(() => {});
    }
  };

  return startLoopbackCredentialProxy(
    {
      ...parsed,
      buildUpstreamHeaders,
      onUpstreamResponse: maybeReportRateLimit,
      route: (method, pathname) => {
        if (!ALLOWED_ANTHROPIC_PATHS.has(pathname)) return { kind: 'missing' };
        if (method !== 'POST') return { kind: 'method' };
        return { gated: GATED_ANTHROPIC_PATHS.has(pathname), kind: 'forward' };
      },
      sendError: anthropicErrorWriter,
      upstreamName: 'Anthropic',
    },
    options,
  );
}

/**
 * Start the per-run loopback proxy for a Codex run on a ChatGPT login. Codex
 * runs against it as an `openai-relay` provider (`base_url` = `baseUrl`, key =
 * `runToken`); the proxy forwards only the Responses and model-list calls to
 * the ChatGPT Codex backend with the real access token and `chatgpt-account-id`.
 */
export async function startCodexChatGPTLocalProxy(
  secret: AgentRunCodexChatGPTLocalProxySecret,
  options: StartLocalCredentialProxyOptions = {},
): Promise<LocalCredentialProxyHandle> {
  const now = options.now ?? Date.now;
  const parsed = parseProxySecret(secret, {
    defaultUpstream: DEFAULT_CODEX_CHATGPT_UPSTREAM,
    label: 'Codex',
    now: now(),
  });
  const accountId = typeof secret.accountId === 'string' ? secret.accountId.trim() : '';
  if (!accountId) throw new Error('The Codex credential LobeHub sent for this run is malformed.');

  return startLoopbackCredentialProxy(
    {
      ...parsed,
      buildUpstreamHeaders: (req, token) =>
        forwardHeaders(req, {
          'authorization': `Bearer ${token}`,
          'chatgpt-account-id': accountId,
        }),
      route: (method, pathname) => {
        const methods = ALLOWED_CODEX_ROUTES[pathname];
        if (!methods) return { kind: 'missing' };
        if (!methods.has(method)) return { kind: 'method' };
        return { gated: GATED_CODEX_PATHS.has(pathname), kind: 'forward' };
      },
      sendError: openAIErrorWriter,
      upstreamName: 'ChatGPT',
    },
    options,
  );
}

/**
 * Start the per-run loopback proxy for an Antigravity run on a Google login.
 * `agy` reaches it through `CLOUD_CODE_URL` with a placeholder login whose
 * access token is `runToken`; the proxy forwards only Cloud Code's
 * `/v1internal:*` RPCs upstream with the real access token.
 */
export async function startAntigravityOAuthLocalProxy(
  secret: AgentRunAntigravityOAuthLocalProxySecret,
  options: StartLocalCredentialProxyOptions = {},
): Promise<LocalCredentialProxyHandle> {
  const now = options.now ?? Date.now;
  const parsed = parseProxySecret(secret, {
    defaultUpstream: DEFAULT_ANTIGRAVITY_CLOUD_CODE_UPSTREAM,
    label: 'Antigravity',
    now: now(),
  });
  const renew =
    options.renewToken ??
    (options.getManagedAuthToken && options.operationId && options.reportServerUrl
      ? createManagedAntigravityTokenRenewer({
          fetch: options.fetch,
          getManagedAuthToken: options.getManagedAuthToken,
          isValidServerUrl: isValidLocalProxyUpstreamBaseUrl,
          operationId: options.operationId,
          serverUrl: options.reportServerUrl,
        })
      : undefined);

  return startLoopbackCredentialProxy(
    {
      ...parsed,
      buildUpstreamHeaders: (req, token) =>
        forwardHeaders(req, { authorization: `Bearer ${token}` }),
      ...(renew ? { renew } : {}),
      route: (method, pathname) => {
        if (!ANTIGRAVITY_RPC_PATH.test(pathname)) return { kind: 'missing' };
        if (method !== 'POST' && method !== 'GET') return { kind: 'method' };
        return { gated: GATED_ANTIGRAVITY_RPCS.has(pathname), kind: 'forward' };
      },
      sendError: googleErrorWriter,
      upstreamName: 'Google Cloud Code',
    },
    options,
  );
}
