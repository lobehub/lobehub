import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import { PassThrough } from 'node:stream';

/** Cloud endpoint a managed device's loopback proxy calls to renew an aging run token. */
export const MANAGED_RENEW_RUN_CREDENTIAL_PATH = '/api/device/managed/renew-run-credential';

/** Renew in the background once less than this remains on the upstream token (Google ~1h). */
export const DEFAULT_PROACTIVE_RENEW_WINDOW_MS = 10 * 60 * 1000;

/** Block the request on renewal once less than this remains (or once already expired). */
export const DEFAULT_BLOCKING_RENEW_WINDOW_MS = 2 * 60 * 1000;

/** Minimum gap between reactive upstream-401 renewal calls on one proxy. */
export const DEFAULT_REACTIVE_RENEW_COOLDOWN_MS = 15_000;

/** Maximum request body buffered in memory for transparent replay after a reactive 401 refresh. */
export const DEFAULT_MAX_REPLAYABLE_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Placeholder `antigravity-oauth-token` expiry written for `agy` when the loopback proxy renews
 * the real Google access token mid-run, so `agy` does not attempt an external refresh with its
 * placeholder refresh token after ~1 hour.
 */
export const RENEWABLE_PLACEHOLDER_LIFETIME_MS = 24 * 60 * 60 * 1000;

const RENEW_REQUEST_TIMEOUT_MS = 15_000;
const FATAL_RENEWAL_STATUSES = new Set([401, 403, 404, 409]);

export interface LocalProxyRenewContext {
  forceRefresh: boolean;
  previousExpiresAt?: string;
  signal: AbortSignal;
}

export interface LocalProxyRenewedToken {
  expiresAt: string;
  token: string;
}

export type LocalProxyRenewFn = (
  context: LocalProxyRenewContext,
) => Promise<LocalProxyRenewedToken | undefined>;

/**
 * Server refused renewal permanently (revoked login, ended operation, unauthorized device, or an
 * older server without the endpoint). The proxy stops retrying renewal for the rest of this run.
 */
export class LocalProxyRenewalFatalError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Run credential renewal refused with HTTP ${status}.`);
    this.name = 'LocalProxyRenewalFatalError';
    this.status = status;
  }
}

export interface ManagedAntigravityRenewerOptions {
  fetch?: typeof fetch;
  /** Returns the managed device's live (auto-refreshed) JWT; never the child's operation JWT. */
  getManagedAuthToken: () => string | undefined;
  isValidServerUrl: (value: unknown) => value is string;
  operationId: string;
  serverUrl: string;
}

/**
 * Build the renewal callback for an Antigravity loopback proxy on a managed cloud device.
 * Authenticates with the daemon's own managed-device JWT (`getManagedAuthToken`), never the
 * child CLI's `LOBEHUB_JWT`, so the spawned CLI cannot call the endpoint itself.
 */
export const createManagedAntigravityTokenRenewer = (
  options: ManagedAntigravityRenewerOptions,
): LocalProxyRenewFn | undefined => {
  if (!options.operationId.trim() || !options.isValidServerUrl(options.serverUrl)) {
    return undefined;
  }
  const endpoint = `${options.serverUrl.replace(/\/+$/, '')}${MANAGED_RENEW_RUN_CREDENTIAL_PATH}`;
  const fetchImpl = options.fetch ?? fetch;
  const operationId = options.operationId.trim();

  return async ({ forceRefresh, previousExpiresAt, signal }) => {
    const deviceToken = options.getManagedAuthToken()?.trim();
    if (!deviceToken) return undefined;

    const timeoutSignal = AbortSignal.timeout(RENEW_REQUEST_TIMEOUT_MS);
    const combinedSignal =
      typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeoutSignal]) : signal;

    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        body: JSON.stringify({
          forceRefresh,
          operationId,
          ...(previousExpiresAt ? { previousExpiresAt } : {}),
          provider: 'antigravity',
        }),
        headers: {
          'Authorization': `Bearer ${deviceToken}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
        redirect: 'error',
        signal: combinedSignal,
      });
    } catch {
      // Network/timeout/abort errors are transient (or proxy shutdown). Never echo auth details.
      return undefined;
    }

    if (FATAL_RENEWAL_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => {});
      throw new LocalProxyRenewalFatalError(response.status);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return undefined;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
    const record = body as Record<string, unknown>;
    const token = typeof record.token === 'string' ? record.token.trim() : '';
    const expiresAt = typeof record.expiresAt === 'string' ? record.expiresAt.trim() : '';
    if (!token || !expiresAt || Number.isNaN(Date.parse(expiresAt))) return undefined;
    return { expiresAt, token };
  };
};

export type ReplayableRequestBody =
  { body: Buffer; buffered: true } | { buffered: false; stream: Readable };

/**
 * Buffer a request body up to `maxBytes` so a reactive 401 token refresh can transparently replay
 * it once. Requests above `maxBytes` spill immediately into a live PassThrough stream without
 * buffering the full payload in memory.
 */
export const readReplayableBody = (
  req: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<ReplayableRequestBody> => {
  const declaredLength = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return Promise.resolve({ buffered: false, stream: req });
  }

  return new Promise<ReplayableRequestBody>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Request aborted'));
    };

    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ body: Buffer.concat(chunks, total), buffered: true });
    };

    const onData = (raw: Buffer | string) => {
      if (settled) return;
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      chunks.push(chunk);
      total += chunk.byteLength;
      if (total > maxBytes) {
        settled = true;
        cleanup();
        const passthrough = new PassThrough();
        for (const bufferedChunk of chunks) passthrough.write(bufferedChunk);
        req.pipe(passthrough);
        req.on('error', (err) => passthrough.destroy(err));
        resolve({ buffered: false, stream: passthrough });
      }
    };

    if (signal.aborted) {
      onAbort();
      return;
    }

    req.on('data', onData);
    req.once('end', onEnd);
    req.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
};

export interface LocalProxyTokenHolderOptions {
  blockingRenewWindowMs?: number;
  expiresAtMs: number;
  now?: () => number;
  proactiveRenewWindowMs?: number;
  reactiveRenewCooldownMs?: number;
  renew?: LocalProxyRenewFn;
  token: string;
}

export interface LocalProxyTokenHolder {
  /** Drop the in-memory token and abort any in-flight renewal. */
  close: () => void;
  /** Current live upstream token, or undefined after close. */
  currentToken: () => string | undefined;
  /** Trigger background or blocking renewal when near/past expiry; returns true if renewal ran. */
  ensureFresh: () => Promise<boolean>;
  /** True when the current token is past its known expiry timestamp. */
  isExpired: () => boolean;
  /** True when a renewal callback is configured. */
  readonly renewable: boolean;
  /**
   * Handle an upstream 401 for `rejectedToken`. Returns true when a fresh, non-expired token
   * differing from `rejectedToken` is available for replay (either already rotated by another
   * request or newly fetched via single-flight renewal).
   */
  renewAfterUnauthorized: (rejectedToken: string) => Promise<boolean>;
}

/**
 * In-memory holder for a local credential proxy's upstream token and its mid-run renewal state
 * machine (proactive background refresh, blocking near-expiry refresh, reactive 401 refresh with
 * single-flight coalescing, cooldown, and fatal-error latching).
 */
export const createLocalProxyTokenHolder = (
  options: LocalProxyTokenHolderOptions,
): LocalProxyTokenHolder => {
  const now = options.now ?? Date.now;
  const proactiveRenewWindowMs =
    options.proactiveRenewWindowMs ?? DEFAULT_PROACTIVE_RENEW_WINDOW_MS;
  const blockingRenewWindowMs = options.blockingRenewWindowMs ?? DEFAULT_BLOCKING_RENEW_WINDOW_MS;
  const reactiveRenewCooldownMs =
    options.reactiveRenewCooldownMs ?? DEFAULT_REACTIVE_RENEW_COOLDOWN_MS;
  const { renew } = options;

  let upstreamToken: string | undefined = options.token;
  let currentExpiresAtMs = options.expiresAtMs;
  let closed = false;
  let renewalFatal = false;
  let lastReactiveRenewAt = Number.NEGATIVE_INFINITY;
  let inFlightRenewal: Promise<boolean> | undefined;
  let renewalController: AbortController | undefined;

  const hasFreshRotatedToken = (rejectedToken: string) =>
    !closed && !!upstreamToken && upstreamToken !== rejectedToken && now() < currentExpiresAtMs;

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

  return {
    close: () => {
      closed = true;
      upstreamToken = undefined;
      renewalController?.abort();
      renewalController = undefined;
    },
    currentToken: () => (closed ? undefined : upstreamToken),
    ensureFresh: async () => {
      if (!renew || renewalFatal || closed) return false;
      const remaining = currentExpiresAtMs - now();
      if (remaining <= blockingRenewWindowMs) {
        await runRenewal(false);
        return true;
      }
      if (remaining <= proactiveRenewWindowMs) {
        void runRenewal(false);
        return true;
      }
      return false;
    },
    isExpired: () => now() >= currentExpiresAtMs,
    renewable: Boolean(renew),
    renewAfterUnauthorized: async (rejectedToken: string) => {
      if (!renew || closed) return false;
      // Another request (proactive or reactive) may already have rotated the token while this
      // request was in flight with `rejectedToken`; replay immediately without another renewal.
      if (hasFreshRotatedToken(rejectedToken)) return true;
      if (renewalFatal) return false;
      if (inFlightRenewal) {
        await inFlightRenewal;
        if (hasFreshRotatedToken(rejectedToken)) return true;
      }
      const ts = now();
      if (ts - lastReactiveRenewAt < reactiveRenewCooldownMs) return false;
      lastReactiveRenewAt = ts;
      const renewed = await runRenewal(true);
      return renewed && hasFreshRotatedToken(rejectedToken);
    },
  };
};
