import { chmod, mkdir, unlink } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

import { encodeFrames, FrameDecoder, frameLimit } from 'boxide';
import WebSocket from 'ws';

import {
  type DirectExecRelayOptions,
  openDirectExecRelayConnection,
  openExecRelayConnection,
  type OpenExecRelayOptions,
} from './execRelay';

export interface ExecSocketBridgeLogger {
  error: (msg: string) => void;
  info: (msg: string) => void;
}

export type ExecBridgeRelaySource = OpenExecRelayOptions | DirectExecRelayOptions;

export type ExecSocketBridgeOptions = ExecBridgeRelaySource & {
  logger?: ExecSocketBridgeLogger;
  socketPath: string;
};

export type ExecTcpBridgeOptions = ExecBridgeRelaySource & {
  host: string;
  logger?: ExecSocketBridgeLogger;
  port: number;
};

export type ExecStdioBridgeOptions = ExecBridgeRelaySource & {
  input?: NodeJS.ReadableStream;
  logger?: ExecSocketBridgeLogger;
  output?: NodeJS.WritableStream;
  signal?: AbortSignal;
};

export interface ExecSocketBridge {
  close: () => Promise<void>;
  readonly socketPath: string;
}

export interface ExecTcpBridge {
  close: () => Promise<void>;
  readonly host: string;
  readonly port: number;
}

const MAX_BRIDGE_FRAME_BYTES = 16 * 1024 * 1024;
const GRACEFUL_SOCKET_END_TIMEOUT_MS = 1000;

const isValidHexToken = (token: string): boolean =>
  token.length > 0 && token.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(token);

const isDirectExecRelay = (source: ExecBridgeRelaySource): source is DirectExecRelayOptions =>
  'relayUrl' in source;

const openBridgeRelay = (source: ExecBridgeRelaySource, signal: AbortSignal) =>
  isDirectExecRelay(source)
    ? openDirectExecRelayConnection(source)
    : openExecRelayConnection(source, signal);

const toBuffer = (data: WebSocket.RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(data);
};

interface StreamBridgeParams {
  input: NodeJS.ReadableStream;
  logger?: ExecSocketBridgeLogger;
  onTeardown?: (graceful: boolean) => void;
  onWebSocketOpened?: (ws: WebSocket) => void;
  output: NodeJS.WritableStream;
  signal?: AbortSignal;
  source: ExecBridgeRelaySource;
}

/**
 * Bridges a single length-prefixed RBEP v1 stream (`input` -> WebSocket,
 * WebSocket -> `output`).
 *
 * - On the `input` -> WebSocket path, length-prefixed RBEP frames are delimited
 *   so every WebSocket binary message carries whole frames only (RBEP §3). Only
 *   the first `Hello` frame is decoded to inject `sessionToken`; all subsequent
 *   frames are forwarded as raw length-prefixed byte slices.
 * - On the WebSocket -> `output` path, binary messages are written directly to
 *   `output`.
 */
function bridgeStreamToRelay(params: StreamBridgeParams): Promise<void> {
  const { input, logger, onTeardown, onWebSocketOpened, output, signal, source } = params;

  // Pause until the upstream ExecRelayDO WebSocket is open so early bytes from
  // the local peer (including `Hello`) are never dropped.
  input.pause();

  return new Promise<void>((resolve, reject) => {
    let ws: WebSocket | undefined;
    let closed = false;
    let helloInjected = false;
    let waitingForDrain = false;
    let pending: Buffer = Buffer.alloc(0);
    let tokenBytes = Buffer.alloc(0);
    // Ends whatever is still opening the relay (a token waiting for approval) with the session.
    const opening = new AbortController();

    const onOutputDrain = () => {
      waitingForDrain = false;
      if (!closed && ws && ws.readyState === WebSocket.OPEN) {
        ws.resume();
      }
    };

    const onInputData = (chunk: Buffer | string) => {
      if (closed || !ws || ws.readyState !== WebSocket.OPEN) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      pending = pending.length === 0 ? buf : Buffer.concat([pending, buf]);

      while (pending.length >= 4) {
        const bodyLen = pending.readUInt32BE(0);
        if (bodyLen > MAX_BRIDGE_FRAME_BYTES) {
          logger?.error(`Exec bridge frame too large (${bodyLen} bytes)`);
          teardown(false);
          return;
        }
        const frameLen = 4 + bodyLen;
        if (pending.length < frameLen) break;

        const rawFrame = pending.subarray(0, frameLen);
        pending = pending.subarray(frameLen);

        if (!helloInjected) {
          helloInjected = true;
          try {
            const decoder = new FrameDecoder(() => frameLimit(MAX_BRIDGE_FRAME_BYTES));
            const [frame] = decoder.push(rawFrame);
            if (frame?.stream === 0 && frame.body.case === 'hello') {
              frame.body.value.token = tokenBytes;
              ws.send(encodeFrames([frame]), { binary: true });
              continue;
            }
          } catch (err) {
            logger?.error(`Exec bridge invalid Hello frame: ${(err as Error).message}`);
            teardown(false);
            return;
          }
        }

        ws.send(rawFrame, { binary: true });
      }
    };

    const onInputEnd = () => teardown(false);
    const onInputClose = () => teardown(false);
    const onInputError = (err: Error) => {
      logger?.error(`Exec bridge input error: ${err.message}`);
      teardown(false);
    };
    const onOutputClose = () => teardown(false);
    const onOutputError = (err: Error) => {
      logger?.error(`Exec bridge output error: ${err.message}`);
      teardown(false);
    };
    const onAbort = () => teardown(false);

    const teardown = (graceful = false, err?: Error) => {
      if (closed) return;
      closed = true;

      input.off('data', onInputData);
      input.off('end', onInputEnd);
      input.off('close', onInputClose);
      input.off('error', onInputError);
      input.pause();

      output.off('drain', onOutputDrain);
      if ((output as unknown) !== (input as unknown)) {
        output.off('close', onOutputClose);
        output.off('error', onOutputError);
      }
      signal?.removeEventListener('abort', onAbort);
      opening.abort();

      if (ws) {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1000);
        }
      }

      onTeardown?.(graceful);
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };

    if (signal?.aborted) {
      teardown(false);
      return;
    }

    input.on('end', onInputEnd);
    input.on('close', onInputClose);
    input.on('error', onInputError);
    if ((output as unknown) !== (input as unknown)) {
      output.on('close', onOutputClose);
      output.on('error', onOutputError);
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    void (async () => {
      try {
        const opened = await openBridgeRelay(source, opening.signal);
        if (closed) {
          opened.ws.close(1000);
          return;
        }
        if (!isValidHexToken(opened.sessionToken)) {
          opened.ws.close(1000);
          throw new Error('Invalid sessionToken: expected non-empty even-length hex string');
        }
        ws = opened.ws;
        tokenBytes = Buffer.from(opened.sessionToken, 'hex');
        onWebSocketOpened?.(ws);
      } catch (err) {
        // Torn down while opening (Ctrl-C during an approval wait): nothing failed.
        if (closed) return;
        const error = err instanceof Error ? err : new Error(String(err));
        logger?.error(`Exec bridge failed to open relay: ${error.message}`);
        teardown(false, error);
        return;
      }

      ws.on('message', (data) => {
        if (closed || !output.writable) return;
        const ok = output.write(toBuffer(data));
        if (!ok && !waitingForDrain && ws) {
          waitingForDrain = true;
          ws.pause();
          output.once('drain', onOutputDrain);
        }
      });
      ws.on('close', () => teardown(true));
      ws.on('error', (err) => {
        logger?.error(`Exec bridge relay error: ${err.message}`);
        teardown(false);
      });

      input.on('data', onInputData);
      input.resume();
    })();
  });
}

/**
 * Bridges a single RBEP v1 session directly over `stdin` / `stdout` (or custom
 * streams in tests), resolving once either side closes or `signal` aborts.
 *
 * Callers must pass a stderr-only `logger` so `stdout` carries pure RBEP
 * binary frames.
 */
export async function runExecStdioBridge(options: ExecStdioBridgeOptions): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  await bridgeStreamToRelay({
    input,
    logger: options.logger,
    output,
    signal: options.signal,
    source: options,
  });
}

function createExecNetServer(source: ExecBridgeRelaySource, logger?: ExecSocketBridgeLogger) {
  const activeSockets = new Set<net.Socket>();
  const activeWebSockets = new Set<WebSocket>();

  const server = net.createServer((socket) => {
    activeSockets.add(socket);
    let sessionWs: WebSocket | undefined;

    void bridgeStreamToRelay({
      input: socket,
      logger,
      onTeardown: (graceful) => {
        activeSockets.delete(socket);
        if (!socket.destroyed) {
          if (graceful && socket.writable) {
            socket.end();
            const timer = setTimeout(() => {
              if (!socket.destroyed) socket.destroy();
            }, GRACEFUL_SOCKET_END_TIMEOUT_MS);
            timer.unref();
            socket.once('close', () => clearTimeout(timer));
          } else {
            socket.destroy();
          }
        }
        if (sessionWs) activeWebSockets.delete(sessionWs);
      },
      onWebSocketOpened: (ws) => {
        sessionWs = ws;
        activeWebSockets.add(ws);
      },
      output: socket,
      source,
    }).catch(() => {
      // Relay open failure is already logged via `logger?.error`; keep the server accepting new connections.
    });
  });

  const closeServer = async () => {
    for (const s of activeSockets) s.destroy();
    for (const w of activeWebSockets) {
      if (w.readyState === WebSocket.OPEN || w.readyState === WebSocket.CONNECTING) {
        w.close(1000);
      }
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return { closeServer, server };
}

/**
 * Listens on a local Unix domain socket (`lh.sock`) and bridges each accepted
 * connection to a fresh `ExecRelayDO` WebSocket session.
 */
export async function createExecSocketBridge(
  options: ExecSocketBridgeOptions,
): Promise<ExecSocketBridge> {
  const { logger, socketPath } = options;
  await mkdir(path.dirname(socketPath), { recursive: true });
  await unlink(socketPath).catch(() => {});

  const { closeServer, server } = createExecNetServer(options, logger);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve();
    });
  });

  if (process.platform !== 'win32') {
    await chmod(socketPath, 0o600).catch(() => {});
  }
  const targetLabel = isDirectExecRelay(options) ? 'direct-relay' : `device=${options.deviceId}`;
  logger?.info(`Exec bridge listening on ${socketPath} -> ${targetLabel}`);

  return {
    close: async () => {
      await closeServer();
      await unlink(socketPath).catch(() => {});
    },
    socketPath,
  };
}

/**
 * Listens on a TCP `host:port` and bridges each accepted connection to an
 * `ExecRelayDO` WebSocket session.
 */
export async function createExecTcpBridge(options: ExecTcpBridgeOptions): Promise<ExecTcpBridge> {
  const { host, logger, port } = options;
  const { closeServer, server } = createExecNetServer(options, logger);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const boundHost = typeof addr === 'object' && addr ? addr.address : host;
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  const formattedHost = net.isIPv6(boundHost) ? `[${boundHost}]` : boundHost;
  const targetLabel = isDirectExecRelay(options) ? 'direct-relay' : `device=${options.deviceId}`;
  logger?.info(`Exec bridge listening on ${formattedHost}:${boundPort} -> ${targetLabel}`);

  return {
    close: closeServer,
    host: boundHost,
    port: boundPort,
  };
}
