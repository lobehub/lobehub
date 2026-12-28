import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';

import type { Hono } from 'hono';
import { type RawData, type WebSocket, WebSocketServer } from 'ws';

export const SOCKET_TUNNEL_PATH = '/trpc/ws';

const HEARTBEAT_INTERVAL_MS = 15_000;
/** The browser stops at 100 and sends the rest over HTTP; more means another client. */
const MAX_IN_FLIGHT = 128;
/** One query; longer inputs do not fit the URL of a GET either. */
const MAX_FRAME_BYTES = 64 * 1024;
/** Answers a client has not read yet stay in memory; past this it is cut off and uses HTTP. */
const MAX_UNREAD_BYTES = 16 * 1024 * 1024;
/** Per server process. A tab refused here keeps using HTTP. */
const MAX_CONNECTIONS = 5000;

/** Only this router answers over the socket, and only with GET, so a mutation cannot run on it. */
const TUNNELED_PREFIX = '/trpc/lambda/';

// Set by the browser or a proxy on the handshake. A frame must not replace them: they decide who
// the caller is and where the caller comes from.
const HANDSHAKE_ONLY_HEADERS =
  /^(?:cookie|forwarded|host|origin|user-agent|x-real-ip|(?:cf|cloudfront|x-amz|x-amzn|x-forwarded|x-vercel)-.*)$/i;
const HOP_BY_HOP_HEADERS = /^(?:connection|content-length|upgrade|sec-websocket-.*)$/i;

interface RequestFrame {
  headers?: Record<string, string>;
  id: number;
  url: string;
}

type ClientFrame = RequestFrame | { cancel: number };

const isSameOrigin = (request: IncomingMessage) => {
  const { host, origin } = request.headers;
  if (!host || !origin) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
};

const refuse = (socket: Duplex, status: string) => {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

const parseFrame = (data: RawData): ClientFrame | undefined => {
  try {
    const frame = JSON.parse(data.toString());
    if (typeof frame?.cancel === 'number') return frame;
    if (typeof frame?.id === 'number' && typeof frame.url === 'string') return frame;
  } catch {
    // Handled as an unknown frame.
  }
};

/** The call as an ordinary request, or nothing when no browser of ours would have sent it. */
const toCallRequest = (frame: RequestFrame, handshake: Request, signal: AbortSignal) => {
  try {
    const url = new URL(frame.url, handshake.url);
    if (url.origin !== new URL(handshake.url).origin || !url.pathname.startsWith(TUNNELED_PREFIX))
      return;
    // A batch would count as one call however many procedures it runs.
    if (url.searchParams.has('batch')) return;

    const headers = new Headers();
    handshake.headers.forEach((value, key) => {
      if (!HOP_BY_HOP_HEADERS.test(key)) headers.set(key, value);
    });
    for (const [key, value] of Object.entries(frame.headers ?? {})) {
      if (!HANDSHAKE_ONLY_HEADERS.test(key) && !HOP_BY_HOP_HEADERS.test(key))
        headers.set(key, value);
    }
    return new Request(url, { headers, signal });
  } catch {
    // An invalid URL or header.
  }
};

export interface SocketTunnelOptions {
  heartbeatIntervalMs?: number;
  maxConnections?: number;
  /** The handshake as a request: same headers, forwarded address and origin as any HTTP call. */
  toRequest: (request: IncomingMessage) => Request;
}

/**
 * Answers `/trpc/lambda` queries over one WebSocket per tab, each as soon as it is ready.
 *
 * Every frame becomes an ordinary request to `app`, so authentication, workspace scope, middleware
 * and error shapes are the HTTP ones and are checked again for each call. tRPC's own WebSocket
 * adapter builds the context once per connection, which would keep a signed-out session or the
 * previous workspace alive for as long as the tab stays open.
 */
export const attachSocketTunnel = (
  server: Server,
  app: Hono,
  {
    heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
    maxConnections = MAX_CONNECTIONS,
    toRequest,
  }: SocketTunnelOptions,
) => {
  const sockets = new WebSocketServer({ maxPayload: MAX_FRAME_BYTES, noServer: true });
  const inFlight = new Map<WebSocket, Map<number, AbortController>>();
  let draining = false;

  const answer = async (
    socket: WebSocket,
    id: number,
    request: Request,
    controller: AbortController,
    calls: Map<number, AbortController>,
  ) => {
    calls.set(id, controller);

    let reply: object;
    try {
      const response = await app.fetch(request);
      if (response.headers.get('content-type')?.startsWith('text/event-stream')) {
        // A subscription never finishes, so reading it would hold the call open for good.
        controller.abort();
        await response.body?.cancel();
        socket.close(1008);
      }
      reply = {
        body: controller.signal.aborted ? '' : await response.text(),
        contentType: response.headers.get('content-type'),
        id,
        status: response.status,
      };
    } catch (error) {
      if (!controller.signal.aborted) console.error('tRPC socket call failed:', error);
      // Without a status the browser repeats the call over HTTP.
      reply = { id };
    }

    calls.delete(id);
    if (socket.readyState !== socket.OPEN) return;
    if (!controller.signal.aborted) {
      let data = JSON.stringify(reply);
      // Larger than the whole queue: the browser repeats this one over HTTP.
      if (Buffer.byteLength(data) > MAX_UNREAD_BYTES) data = JSON.stringify({ id });
      if (socket.bufferedAmount + Buffer.byteLength(data) > MAX_UNREAD_BYTES) {
        socket.terminate();
        return;
      }
      socket.send(data);
    }
    if (draining && calls.size === 0) socket.close(1001);
  };

  const accept = (socket: WebSocket, handshake: Request) => {
    const calls = new Map<number, AbortController>();
    inFlight.set(socket, calls);

    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) {
        socket.terminate();
        return;
      }
      alive = false;
      socket.ping();
      // Page scripts cannot see protocol pings; this frame tells them the connection still works.
      socket.send('{"heartbeat":true}');
    }, heartbeatIntervalMs);
    heartbeat.unref();

    socket.on('pong', () => {
      alive = true;
    });
    socket.on('error', (error) => console.warn(`tRPC socket error: ${error.message}`));
    socket.on('close', () => {
      clearInterval(heartbeat);
      inFlight.delete(socket);
      for (const controller of calls.values()) controller.abort();
    });
    socket.on('message', (data) => {
      // A closing socket still delivers frames until the other side confirms.
      if (socket.readyState !== socket.OPEN) return;
      const frame = parseFrame(data);
      if (!frame) {
        socket.close(1003);
        return;
      }
      if ('cancel' in frame) {
        calls.get(frame.cancel)?.abort();
        return;
      }
      const controller = new AbortController();
      const request = toCallRequest(frame, handshake, controller.signal);
      if (!request || calls.has(frame.id) || calls.size >= MAX_IN_FLIGHT) {
        socket.close(1008);
        return;
      }
      void answer(socket, frame.id, request, controller, calls);
    });

    if (draining) socket.close(1001);
  };

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());

    if (request.url?.split('?')[0] !== SOCKET_TUNNEL_PATH) return refuse(socket, '404 Not Found');
    // The handshake carries the session cookie from any site and CORS does not cover it.
    if (!isSameOrigin(request)) return refuse(socket, '403 Forbidden');
    if (draining || inFlight.size >= maxConnections)
      return refuse(socket, '503 Service Unavailable');

    const handshake = toRequest(request);
    sockets.handleUpgrade(request, socket, head, (ws) => accept(ws, handshake));
  });

  /** Lets running calls finish, then closes; an open socket would hold `server.close()`. */
  const drain = () => {
    draining = true;
    for (const [socket, calls] of inFlight) if (calls.size === 0) socket.close(1001);
  };

  return { drain };
};
