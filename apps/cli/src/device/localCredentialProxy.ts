import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

import type { AgentRunClaudeOAuthLocalProxySecret } from '@lobechat/types';

/** The beta flag Anthropic requires on requests authenticated with a Claude OAuth token. */
export const ANTHROPIC_OAUTH_BETA = 'oauth-2025-04-20';

const DEFAULT_ANTHROPIC_UPSTREAM = 'https://api.anthropic.com';

/** The only upstream paths a proxied Claude Code run may reach; everything else is 404. */
const ALLOWED_ANTHROPIC_PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens']);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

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

export interface LocalCredentialProxyHandle {
  /** Ephemeral `http://127.0.0.1:<port>` base URL handed to the child CLI. */
  baseUrl: string;
  /** Stop accepting requests, abort in-flight upstream calls, and clear secrets from memory. */
  close: () => Promise<void>;
  /** Random per-run bearer token handed to the child CLI as `ANTHROPIC_AUTH_TOKEN`. */
  runToken: string;
}

export interface StartLocalCredentialProxyOptions {
  /** Injectable `fetch` implementation (tests). Defaults to global `fetch`. */
  fetch?: typeof fetch;
  /** Injectable clock (tests). Defaults to `Date.now`. */
  now?: () => number;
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

const sendAnthropicError = (res: ServerResponse, status: number, type: string, message: string) => {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify({ error: { message, type }, type: 'error' });
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    'content-type': 'application/json',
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

/**
 * Start an ephemeral per-run loopback (`127.0.0.1`) credential-injecting proxy
 * inside `lh connect`.
 *
 * The real OAuth token stays strictly in this process's closure memory and is
 * never written to disk or passed into the child CLI's environment. The child
 * receives only `runToken` (`ANTHROPIC_AUTH_TOKEN`) and `baseUrl`
 * (`ANTHROPIC_BASE_URL`); every request is verified in constant time, checked
 * against `expiresAt` and the allowed Messages API paths, stripped of its
 * ephemeral bearer token, injected with the real OAuth token + OAuth beta
 * header, and sent directly upstream from this host's own egress IP.
 */
export async function startClaudeOAuthLocalProxy(
  secret: AgentRunClaudeOAuthLocalProxySecret,
  options: StartLocalCredentialProxyOptions = {},
): Promise<LocalCredentialProxyHandle> {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;

  const trimmedToken = typeof secret.token === 'string' ? secret.token.trim() : '';
  const expiresAtMs =
    typeof secret.expiresAt === 'string' ? Date.parse(secret.expiresAt) : Number.NaN;
  if (!trimmedToken || Number.isNaN(expiresAtMs)) {
    throw new Error('The Claude Code credential LobeHub sent for this run is malformed.');
  }
  if (
    secret.upstreamBaseUrl !== undefined &&
    !isValidLocalProxyUpstreamBaseUrl(secret.upstreamBaseUrl)
  ) {
    throw new Error(
      'The Claude Code credential LobeHub sent for this run has an invalid upstream URL.',
    );
  }
  if (expiresAtMs <= now()) {
    throw new Error(
      `The Claude Code credential LobeHub sent for this run expired at ${new Date(expiresAtMs).toISOString()}. Contact the LobeHub team to renew it.`,
    );
  }

  const upstreamOrigin = (secret.upstreamBaseUrl ?? DEFAULT_ANTHROPIC_UPSTREAM).replace(/\/+$/, '');
  let oauthToken: string | undefined = trimmedToken;
  const runToken = randomBytes(32).toString('base64url');
  let expectedRunTokenHash: Buffer | undefined = sha256(runToken);
  let closed = false;
  const inFlight = new Set<AbortController>();

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    // Prevent an abrupt child disconnect from surfacing as an unhandled stream error.
    req.on('error', () => {});
    res.on('error', () => {});

    if (closed || !oauthToken || !expectedRunTokenHash) {
      sendAnthropicError(
        res,
        401,
        'authentication_error',
        'This LobeHub run has ended; its token no longer works.',
      );
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendAnthropicError(res, 400, 'invalid_request_error', 'Malformed request URL.');
      return;
    }

    if (!ALLOWED_ANTHROPIC_PATHS.has(url.pathname)) {
      sendAnthropicError(res, 404, 'not_found_error', 'Not found');
      return;
    }
    if (req.method !== 'POST') {
      sendAnthropicError(res, 405, 'invalid_request_error', 'Method not allowed');
      return;
    }

    const presented = extractRunBearerToken(req);
    if (!presented || !timingSafeEqual(sha256(presented), expectedRunTokenHash)) {
      sendAnthropicError(res, 401, 'authentication_error', 'Invalid LobeHub run token.');
      return;
    }

    if (now() >= expiresAtMs) {
      sendAnthropicError(
        res,
        401,
        'authentication_error',
        'This LobeHub run credential has expired.',
      );
      return;
    }

    const controller = new AbortController();
    inFlight.add(controller);
    const onClientClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClientClose);

    try {
      const upstream = await fetchImpl(`${upstreamOrigin}${url.pathname}${url.search}`, {
        body: Readable.toWeb(req) as unknown as BodyInit,
        duplex: 'half',
        headers: buildUpstreamHeaders(req, oauthToken),
        method: 'POST',
        signal: controller.signal,
      } as RequestInit);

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
        sendAnthropicError(
          res,
          502,
          'api_error',
          'The local credential proxy could not reach Anthropic.',
        );
      } else if (!res.writableEnded) {
        res.destroy();
      }
    } finally {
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
      oauthToken = undefined;
      expectedRunTokenHash = undefined;
      activeProxies.delete(handle);
      for (const controller of inFlight) controller.abort();
      inFlight.clear();
      closePromise = new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      return closePromise;
    },
    runToken,
  };

  activeProxies.add(handle);
  return handle;
}
