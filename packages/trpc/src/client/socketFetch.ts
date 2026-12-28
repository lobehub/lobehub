import { isDesktop } from '@/const/version';

/** Contract with the server: `apps/server/src/router-hono/trpc/socketTunnel.ts`. */
const SOCKET_PATH = '/trpc/ws';

// The server sends a heartbeat every 15 s. Without one for this long the connection is dead, which
// the browser may not report for minutes after a network change or a sleep.
const SILENCE_LIMIT_MS = 40_000;
const LIVENESS_CHECK_MS = 5000;
const MAX_IN_FLIGHT = 100;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 60_000;
/** A proxy that never let one through keeps refusing; stop asking until the page reloads. */
const MAX_FAILED_CONNECTS = 3;

interface ResponseFrame {
  body?: string;
  contentType?: string | null;
  id?: number;
  status?: number;
}

interface PendingCall {
  reject: (error: unknown) => void;
  resolve: (response: Response) => void;
}

let socket: WebSocket | undefined;
let pending = new Map<number, PendingCall>();
let releaseSocket: (() => void) | undefined;
let nextId = 1;
let lastHeardAt = 0;
let everOpened = false;
let failedConnects = 0;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

const isEnabled = () =>
  !isDesktop &&
  typeof window !== 'undefined' &&
  typeof WebSocket !== 'undefined' &&
  window.global_serverConfigStore?.getState()?.featureFlags?.enableTrpcWebSocket === true;

const connect = () => {
  if (socket || reconnectTimer || (!everOpened && failedConnects >= MAX_FAILED_CONNECTS)) return;

  const url = new URL(SOCKET_PATH, location.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';

  const current = new WebSocket(url);
  const calls = new Map<number, PendingCall>();
  let opened = false;
  let closed = false;
  socket = current;
  pending = calls;

  const onClosed = () => {
    if (closed) return;
    closed = true;
    clearInterval(liveness);
    for (const call of calls.values()) call.reject(new Error('tRPC socket closed'));
    calls.clear();
    // `closeSocket` already let go of it, and the next call opens a new one.
    if (socket !== current) return;

    socket = undefined;
    if (!opened) failedConnects += 1;
    // Random, so that a restarted server does not get every tab back at once.
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
    reconnectAttempts += 1;
    reconnectTimer = setTimeout(
      () => {
        reconnectTimer = undefined;
        if (isEnabled()) connect();
      },
      delay * (0.5 + Math.random() / 2),
    );
  };

  const liveness = setInterval(() => {
    if (!opened || Date.now() - lastHeardAt <= SILENCE_LIMIT_MS) return;
    current.close();
    // A dead connection reports `close` only after its own timeout.
    onClosed();
  }, LIVENESS_CHECK_MS);
  releaseSocket = onClosed;

  current.addEventListener('open', () => {
    opened = true;
    everOpened = true;
    lastHeardAt = Date.now();
  });
  current.addEventListener('message', (event) => {
    lastHeardAt = Date.now();
    reconnectAttempts = 0;

    const frame = JSON.parse(event.data as string) as ResponseFrame;
    if (frame.id === undefined) return;
    const call = calls.get(frame.id);
    if (!call) return;
    calls.delete(frame.id);

    if (frame.status === undefined) {
      call.reject(new Error('tRPC socket call failed'));
      return;
    }
    call.resolve(
      new Response(frame.body, {
        headers: frame.contentType ? { 'content-type': frame.contentType } : {},
        status: frame.status,
      }),
    );
  });
  current.addEventListener('close', onClosed);
};

/**
 * Drops the connection. It carries the cookies of its handshake, so it must go when they or the
 * signed-in user change. Running queries are repeated over HTTP at once: an answer still on its way
 * belongs to the old cookies. The next query opens a new connection.
 */
export const closeSocket = () => {
  const current = socket;
  socket = undefined;
  releaseSocket?.();
  current?.close();
};

/**
 * Whether a query can leave over the socket right now. Never a reason to wait: until the socket is
 * open the caller uses HTTP, and this call starts the connection for the next ones.
 */
export const isSocketReady = () => {
  if (!isEnabled()) {
    if (socket) closeSocket();
    return false;
  }

  if (!socket) {
    connect();
    return false;
  }

  return (
    socket.readyState === WebSocket.OPEN &&
    pending.size < MAX_IN_FLIGHT &&
    Date.now() - lastHeardAt <= SILENCE_LIMIT_MS
  );
};

const send = (url: string, init: RequestInit | undefined) =>
  new Promise<Response>((resolve, reject) => {
    const current = socket;
    if (!current || current.readyState !== WebSocket.OPEN) {
      reject(new Error('tRPC socket is not open'));
      return;
    }

    const calls = pending;
    const id = nextId++;
    const signal = init?.signal;
    const onAbort = () => {
      calls.delete(id);
      if (current.readyState === WebSocket.OPEN) current.send(JSON.stringify({ cancel: id }));
      reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    };
    const settle =
      <T>(finish: (value: T) => void) =>
      (value: T) => {
        signal?.removeEventListener('abort', onAbort);
        finish(value);
      };

    calls.set(id, { reject: settle(reject), resolve: settle(resolve) });
    signal?.addEventListener('abort', onAbort, { once: true });
    current.send(
      JSON.stringify({ headers: Object.fromEntries(new Headers(init?.headers)), id, url }),
    );
  });

/**
 * `fetch` for one tRPC query over the socket. Queries are safe to repeat, so whatever the socket
 * cannot deliver goes to `fallback` (HTTP): a dropped connection, a non-tRPC answer, or a 401,
 * which may only mean that the handshake's session cookie is out of date.
 */
export const createSocketFetch =
  (fallback: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) =>
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (init?.signal?.aborted) return fallback(input, init);

    let response: Response;
    try {
      response = await send(String(input), init);
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      return fallback(input, init);
    }

    if (response.status === 401) {
      const retried = await fallback(input, init);
      // Signed out on both: a new handshake would not help.
      if (retried.status !== 401) closeSocket();
      return retried;
    }
    if (!response.headers.get('content-type')?.includes('json')) return fallback(input, init);
    return response;
  };
