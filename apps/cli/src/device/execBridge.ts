import { chmod, mkdir, unlink } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

import { encodeFrames, FrameDecoder, frameLimit } from 'boxide-js';
import WebSocket from 'ws';

import { openExecRelayConnection, type OpenExecRelayOptions } from './execRelay';

export interface ExecSocketBridgeLogger {
  error: (msg: string) => void;
  info: (msg: string) => void;
}

export interface ExecSocketBridgeOptions extends OpenExecRelayOptions {
  logger?: ExecSocketBridgeLogger;
  socketPath: string;
}

export interface ExecSocketBridge {
  close: () => Promise<void>;
  readonly socketPath: string;
}

const MAX_BRIDGE_FRAME_BYTES = 16 * 1024 * 1024;

const toBuffer = (data: WebSocket.RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(data);
};

/**
 * Listens on a local Unix domain socket (`lh.sock`) and bridges each accepted
 * connection to a fresh `ExecRelayDO` WebSocket session for `options.deviceId`.
 *
 * - On the local-socket -> WebSocket path, length-prefixed RBEP frames are
 *   delimited so every WebSocket binary message carries whole frames only
 *   (RBEP §3). Only the first `Hello` frame is decoded to inject the
 *   per-session `sessionToken` minted by `/api/exec/open`; all subsequent
 *   frames are forwarded as raw length-prefixed byte slices.
 * - On the WebSocket -> local-socket path, binary messages are written
 *   directly to the Unix socket.
 */
export async function createExecSocketBridge(
  options: ExecSocketBridgeOptions,
): Promise<ExecSocketBridge> {
  const { logger, socketPath } = options;
  await mkdir(path.dirname(socketPath), { recursive: true });
  await unlink(socketPath).catch(() => {});

  const activeSockets = new Set<net.Socket>();
  const activeWebSockets = new Set<WebSocket>();

  const server = net.createServer((socket) => {
    activeSockets.add(socket);
    // Pause until the upstream ExecRelayDO WebSocket is open so early bytes
    // from the local peer (including `Hello`) are never dropped.
    socket.pause();

    let ws: WebSocket | undefined;
    let closed = false;
    const teardown = () => {
      if (closed) return;
      closed = true;
      activeSockets.delete(socket);
      if (!socket.destroyed) socket.destroy();
      if (ws) {
        activeWebSockets.delete(ws);
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1000);
        }
      }
    };

    socket.on('close', teardown);
    socket.on('error', (err) => {
      logger?.error(`Exec bridge socket error: ${err.message}`);
      teardown();
    });

    void (async () => {
      let sessionToken: string;
      try {
        const opened = await openExecRelayConnection(options);
        if (closed) {
          opened.ws.close(1000);
          return;
        }
        ws = opened.ws;
        sessionToken = opened.sessionToken;
        activeWebSockets.add(ws);
      } catch (err) {
        logger?.error(`Exec bridge failed to open relay: ${(err as Error).message}`);
        teardown();
        return;
      }

      const tokenBytes = Buffer.from(sessionToken, 'hex');
      let helloInjected = false;
      let pending = Buffer.alloc(0);

      ws.on('message', (data) => {
        if (closed || socket.destroyed) return;
        const buf = toBuffer(data);
        socket.write(buf);
      });
      ws.on('close', teardown);
      ws.on('error', (err) => {
        logger?.error(`Exec bridge relay error: ${err.message}`);
        teardown();
      });

      socket.on('data', (chunk: Buffer) => {
        if (closed || !ws || ws.readyState !== WebSocket.OPEN) return;
        pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);

        while (pending.length >= 4) {
          const bodyLen = pending.readUInt32BE(0);
          if (bodyLen > MAX_BRIDGE_FRAME_BYTES) {
            logger?.error(`Exec bridge frame too large (${bodyLen} bytes)`);
            teardown();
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
              teardown();
              return;
            }
          }

          ws.send(rawFrame, { binary: true });
        }
      });

      socket.resume();
    })();
  });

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
  logger?.info(`Exec bridge listening on ${socketPath} -> device=${options.deviceId}`);

  return {
    close: async () => {
      for (const s of activeSockets) s.destroy();
      for (const w of activeWebSockets) {
        if (w.readyState === WebSocket.OPEN || w.readyState === WebSocket.CONNECTING) {
          w.close(1000);
        }
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await unlink(socketPath).catch(() => {});
    },
    socketPath,
  };
}
