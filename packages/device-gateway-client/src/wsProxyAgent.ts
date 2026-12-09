import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';

const MAX_PROXY_HEADER_BYTES = 64 * 1024;

const stripBrackets = (host: string): string =>
  host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;

const defaultPortForProtocol = (protocol: string): number =>
  protocol === 'wss:' || protocol === 'https:' ? 443 : 80;

const parseNoProxyEntries = (env: Record<string, string | undefined>): string[] => {
  const entries: string[] = [];
  for (const key of ['NO_PROXY', 'no_proxy']) {
    const raw = env[key];
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const trimmed = part.trim().toLowerCase();
      if (trimmed) entries.push(trimmed);
    }
  }
  return entries;
};

const isBypassedByNoProxy = (
  target: URL,
  env: Record<string, string | undefined>,
): boolean => {
  const entries = parseNoProxyEntries(env);
  if (entries.length === 0) return false;

  const targetHost = stripBrackets(target.hostname.toLowerCase());
  const targetPort = Number(target.port || defaultPortForProtocol(target.protocol));

  for (const entry of entries) {
    if (entry === '*') return true;

    let patternHost = entry;
    let patternPort: number | undefined;

    if (entry.startsWith('[')) {
      const closeIdx = entry.indexOf(']');
      if (closeIdx !== -1) {
        patternHost = entry.slice(1, closeIdx);
        const rest = entry.slice(closeIdx + 1);
        if (rest.startsWith(':')) {
          const parsedPort = Number(rest.slice(1));
          if (Number.isInteger(parsedPort) && parsedPort > 0) patternPort = parsedPort;
        }
      }
    } else {
      const colonIdx = entry.lastIndexOf(':');
      // Only treat `:port` as a port separator when there's a single colon (not bare IPv6 like `::1`).
      if (colonIdx > 0 && entry.indexOf(':') === colonIdx) {
        const parsedPort = Number(entry.slice(colonIdx + 1));
        if (Number.isInteger(parsedPort) && parsedPort > 0) {
          patternHost = entry.slice(0, colonIdx);
          patternPort = parsedPort;
        }
      }
    }

    if (patternPort !== undefined && patternPort !== targetPort) continue;

    const normalized = patternHost.startsWith('.') ? patternHost.slice(1) : patternHost;
    if (!normalized) continue;

    if (targetHost === normalized || targetHost.endsWith(`.${normalized}`)) {
      return true;
    }
  }

  return false;
};

/**
 * Resolves the HTTP(S) proxy URL for a WebSocket target URL from standard
 * environment variables (`HTTPS_PROXY` / `https_proxy` for `wss:`,
 * `HTTP_PROXY` / `http_proxy` for `ws:`), respecting `NO_PROXY` / `no_proxy`.
 */
export function resolveWebSocketProxyUrl(
  targetUrl: string,
  env: Record<string, string | undefined> = process.env,
): URL | undefined {
  let target: URL;
  try {
    target = new URL(targetUrl);
  } catch {
    return undefined;
  }

  if (isBypassedByNoProxy(target, env)) return undefined;

  const isSecure = target.protocol === 'wss:' || target.protocol === 'https:';
  const rawProxy = isSecure
    ? env.HTTPS_PROXY || env.https_proxy
    : env.HTTP_PROXY || env.http_proxy;

  if (!rawProxy?.trim()) return undefined;

  try {
    const proxy = new URL(rawProxy.trim());
    if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') return undefined;
    return proxy;
  } catch {
    return undefined;
  }
}

const ABORT_SIGNAL = Symbol('connectAbortSignal');

interface ConnectAgentOptions {
  [ABORT_SIGNAL]?: AbortSignal;
  ca?: tls.ConnectionOptions['ca'];
  cert?: tls.ConnectionOptions['cert'];
  checkServerIdentity?: tls.ConnectionOptions['checkServerIdentity'];
  host?: string;
  hostname?: string;
  key?: tls.ConnectionOptions['key'];
  port?: number | string;
  rejectUnauthorized?: boolean;
  servername?: string;
  timeout?: number;
}

/**
 * Minimal zero-dependency HTTP CONNECT `http.Agent` for `ws` WebSocket clients.
 * Tunnels `wss://` (with TLS upgrade) and `ws://` connections through an
 * HTTP/HTTPS proxy server using `CONNECT host:port HTTP/1.1`.
 */
export class HttpConnectProxyAgent extends http.Agent {
  declare defaultPort: number;
  declare protocol: string;
  readonly proxyUrl: URL;
  readonly secureEndpoint: boolean;
  private readonly defaultTargetHost: string;
  private readonly defaultTargetPort: number;

  constructor(proxyUrl: URL, targetUrl: URL) {
    super({ keepAlive: false });
    this.proxyUrl = proxyUrl;
    this.secureEndpoint = targetUrl.protocol === 'wss:' || targetUrl.protocol === 'https:';
    this.protocol = this.secureEndpoint ? 'https:' : 'http:';
    this.defaultPort = this.secureEndpoint ? 443 : 80;
    this.defaultTargetHost = stripBrackets(targetUrl.hostname);
    this.defaultTargetPort = Number(
      targetUrl.port || defaultPortForProtocol(targetUrl.protocol),
    );
  }

  addRequest(req: http.ClientRequest, options: http.ClientRequestArgs & ConnectAgentOptions): void {
    const ac = new AbortController();
    if (req.destroyed) {
      ac.abort();
    } else {
      const onReqAbort = () => ac.abort();
      const onSocket = () => {
        req.off('close', onReqAbort);
        req.off('error', onReqAbort);
      };
      req.once('close', onReqAbort);
      req.once('error', onReqAbort);
      req.once('socket', onSocket);
    }

    const optsWithSignal = { ...options, [ABORT_SIGNAL]: ac.signal };
    (
      http.Agent.prototype as unknown as {
        addRequest: (req: http.ClientRequest, options: http.ClientRequestArgs) => void;
      }
    ).addRequest.call(this, req, optsWithSignal);
  }

  // `http.Agent` invokes `createConnection(options, callback)` when opening a new socket.
  override createConnection(
    options: http.ClientRequestArgs & ConnectAgentOptions,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const done = (err: Error | null, socket?: Duplex) => {
      if (callback) callback(err, socket as Duplex);
    };

    const abortSignal = options[ABORT_SIGNAL];
    if (abortSignal?.aborted) {
      done(new Error('Request aborted during CONNECT handshake'));
      return undefined;
    }

    const rawTargetHost = options.hostname || options.host || this.defaultTargetHost;
    const targetHost = stripBrackets(rawTargetHost);
    const targetPort = Number(options.port || this.defaultTargetPort);
    const authorityHost = targetHost.includes(':') ? `[${targetHost}]` : targetHost;
    const authority = `${authorityHost}:${targetPort}`;

    const proxyHost = stripBrackets(this.proxyUrl.hostname);
    const proxyPort = Number(
      this.proxyUrl.port || defaultPortForProtocol(this.proxyUrl.protocol),
    );

    const proxySocket: net.Socket =
      this.proxyUrl.protocol === 'https:'
        ? tls.connect({
            host: proxyHost,
            port: proxyPort,
            ...(net.isIP(proxyHost) ? {} : { servername: proxyHost }),
          })
        : net.connect({ host: proxyHost, port: proxyPort });

    let settled = false;
    let headerBuf: Buffer = Buffer.alloc(0);

    const timeoutMs =
      typeof options.timeout === 'number' && options.timeout > 0 ? options.timeout : undefined;

    const cleanup = () => {
      proxySocket.off('connect', onConnect);
      proxySocket.off('secureConnect', onConnect);
      proxySocket.off('data', onData);
      proxySocket.off('error', onError);
      proxySocket.off('end', onEnd);
      proxySocket.off('close', onClose);
      if (timeoutMs !== undefined) {
        proxySocket.setTimeout(0);
        proxySocket.off('timeout', onTimeout);
      }
      abortSignal?.removeEventListener('abort', onAbort);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      proxySocket.destroy();
      done(err);
    };

    const onError = (err: Error) => fail(err);
    const onEnd = () => fail(new Error('Proxy closed connection during CONNECT handshake'));
    const onClose = () => fail(new Error('Proxy socket closed during CONNECT handshake'));
    const onAbort = () => fail(new Error('Request aborted during CONNECT handshake'));
    const onTimeout = () =>
      fail(new Error(`Proxy CONNECT handshake timed out after ${timeoutMs}ms`));

    const onConnect = () => {
      try {
        const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
        if (this.proxyUrl.username || this.proxyUrl.password) {
          const creds = `${decodeURIComponent(this.proxyUrl.username)}:${decodeURIComponent(this.proxyUrl.password)}`;
          lines.push(`Proxy-Authorization: Basic ${Buffer.from(creds).toString('base64')}`);
        }
        lines.push('', '');
        proxySocket.write(lines.join('\r\n'));
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    };

    const onData = (chunk: Buffer) => {
      headerBuf = headerBuf.length === 0 ? chunk : Buffer.concat([headerBuf, chunk]);
      const headerEnd = headerBuf.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        if (headerBuf.length > MAX_PROXY_HEADER_BYTES) {
          fail(new Error('Proxy CONNECT response headers exceeded limit'));
        }
        return;
      }

      const statusLine = headerBuf.subarray(0, headerEnd).toString('latin1').split('\r\n')[0] ?? '';
      const match = /^HTTP\/\d\.\d\s+(\d{3})\b/.exec(statusLine);
      const statusCode = match ? Number(match[1]) : 0;
      if (statusCode !== 200) {
        fail(new Error(`Proxy CONNECT to ${authority} failed: ${statusLine || 'invalid response'}`));
        return;
      }

      const leftover = headerBuf.subarray(headerEnd + 4);
      settled = true;
      cleanup();
      if (leftover.length > 0) {
        proxySocket.unshift(leftover);
      }

      if (this.secureEndpoint) {
        const rawServername = options.servername || targetHost;
        const tlsOptions: tls.ConnectionOptions = {
          host: targetHost,
          socket: proxySocket,
        };
        if (rawServername && !net.isIP(rawServername)) {
          tlsOptions.servername = rawServername;
        }
        if (options.ca !== undefined) tlsOptions.ca = options.ca;
        if (options.cert !== undefined) tlsOptions.cert = options.cert;
        if (options.key !== undefined) tlsOptions.key = options.key;
        if (options.checkServerIdentity !== undefined) {
          tlsOptions.checkServerIdentity = options.checkServerIdentity;
        }
        if (options.rejectUnauthorized !== undefined) {
          tlsOptions.rejectUnauthorized = options.rejectUnauthorized;
        }
        const tlsSocket = tls.connect(tlsOptions);
        done(null, tlsSocket);
      } else {
        done(null, proxySocket);
      }
    };

    proxySocket.once(this.proxyUrl.protocol === 'https:' ? 'secureConnect' : 'connect', onConnect);
    proxySocket.on('data', onData);
    proxySocket.once('error', onError);
    proxySocket.once('end', onEnd);
    proxySocket.once('close', onClose);
    if (timeoutMs !== undefined) {
      proxySocket.setTimeout(timeoutMs, onTimeout);
    }
    abortSignal?.addEventListener('abort', onAbort, { once: true });

    // Return undefined so Node's http.Agent waits for the async callback once
    // the CONNECT tunnel (and optional TLS upgrade) is established.
    return undefined;
  }
}

/**
 * Creates an HTTP CONNECT `http.Agent` for `new WebSocket(url, { agent })` when
 * `HTTPS_PROXY` / `https_proxy` (for `wss:`) or `HTTP_PROXY` / `http_proxy`
 * (for `ws:`) is configured and `NO_PROXY` / `no_proxy` does not bypass the target.
 * Returns `undefined` when no proxy applies.
 */
export function createWebSocketProxyAgent(
  targetUrl: string,
  env: Record<string, string | undefined> = process.env,
): http.Agent | undefined {
  const proxyUrl = resolveWebSocketProxyUrl(targetUrl, env);
  if (!proxyUrl) return undefined;
  return new HttpConnectProxyAgent(proxyUrl, new URL(targetUrl));
}
