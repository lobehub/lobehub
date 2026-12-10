import type http from 'node:http';

import { HttpsProxyAgent } from 'https-proxy-agent';
import { getProxyForUrl } from 'proxy-from-env';

const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
] as const;

const withProxyEnv = <T>(env: Record<string, string | undefined>, fn: () => T): T => {
  if (env === process.env) return fn();
  const saved = Object.fromEntries(PROXY_ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of PROXY_ENV_KEYS) {
      const value = env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return fn();
  } finally {
    for (const key of PROXY_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
};

/**
 * Resolves the HTTP(S) proxy URL for a WebSocket target URL from standard
 * environment variables (`HTTPS_PROXY` / `https_proxy` for `wss:`,
 * `HTTP_PROXY` / `http_proxy` for `ws:`, `ALL_PROXY`, `NO_PROXY` / `no_proxy`).
 */
export function resolveWebSocketProxyUrl(
  targetUrl: string,
  env: Record<string, string | undefined> = process.env,
): URL | undefined {
  let lookupUrl: URL;
  try {
    lookupUrl = new URL(targetUrl);
  } catch {
    return undefined;
  }

  if (lookupUrl.protocol === 'wss:') lookupUrl.protocol = 'https:';
  else if (lookupUrl.protocol === 'ws:') lookupUrl.protocol = 'http:';
  else if (lookupUrl.protocol !== 'https:' && lookupUrl.protocol !== 'http:') return undefined;

  const rawProxy = withProxyEnv(env, () => getProxyForUrl(lookupUrl.toString()));
  if (!rawProxy) return undefined;

  try {
    const proxy = new URL(rawProxy);
    if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') return undefined;
    if (proxy.username) decodeURIComponent(proxy.username);
    if (proxy.password) decodeURIComponent(proxy.password);
    return proxy;
  } catch {
    return undefined;
  }
}

/**
 * Creates an HTTP CONNECT `HttpsProxyAgent` for `new WebSocket(url, { agent })`
 * when a matching HTTP(S) proxy is configured and `NO_PROXY` does not bypass
 * the target. Returns `undefined` when no proxy applies.
 */
export function createWebSocketProxyAgent(
  targetUrl: string,
  env: Record<string, string | undefined> = process.env,
): http.Agent | undefined {
  const proxyUrl = resolveWebSocketProxyUrl(targetUrl, env);
  if (!proxyUrl) return undefined;
  return new HttpsProxyAgent(proxyUrl);
}
