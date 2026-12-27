import { createHash } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** One newline-delimited JSON line may not exceed this; a peer sending more is cut off. */
export const MAX_LINE_BYTES = 1024 * 1024;

/** macOS caps a unix socket path (sun_path) at 104 bytes, the terminator included. */
const MAX_SOCKET_PATH = 103;

/** A message link over one socket, newline-delimited JSON in both directions. */
export interface JsonLink<In, Out> {
  close: () => void;
  onClose: (listener: () => void) => void;
  onMessage: (listener: (message: In) => void) => void;
  send: (message: Out) => void;
}

export const jsonLink = <In, Out>(socket: net.Socket): JsonLink<In, Out> => {
  const messageListeners = new Set<(message: In) => void>();
  const closeListeners = new Set<() => void>();
  let buffered = '';
  let closed = false;
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffered += chunk;
    let newline = buffered.indexOf('\n');
    while (newline !== -1) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      newline = buffered.indexOf('\n');
      if (line.length > MAX_LINE_BYTES) {
        socket.destroy();
        return;
      }
      if (!line) continue;
      let message: In;
      try {
        message = JSON.parse(line) as In;
      } catch {
        continue;
      }
      for (const listener of messageListeners) listener(message);
    }
    // What is left is one unfinished line.
    if (buffered.length > MAX_LINE_BYTES) socket.destroy();
  });
  const onEnd = () => {
    if (closed) return;
    closed = true;
    for (const listener of closeListeners) listener();
  };
  socket.on('close', onEnd);
  socket.on('error', () => socket.destroy());
  return {
    close: () => socket.end(),
    onClose: (listener) => closeListeners.add(listener),
    onMessage: (listener) => messageListeners.add(listener),
    send: (message) => {
      if (!closed && socket.writable) socket.write(`${JSON.stringify(message)}\n`);
    },
  };
};

/**
 * Where the helper of `userDataDir` listens: inside that folder when the path fits a unix socket,
 * otherwise (a long `--user-data-dir`) a temp-dir name derived from it.
 */
export const helperSocketPath = (userDataDir: string) => {
  const inside = path.join(userDataDir, 'stream-helper', 'helper.sock');
  if (Buffer.byteLength(inside) <= MAX_SOCKET_PATH) return inside;
  const hash = createHash('sha256').update(userDataDir).digest('hex').slice(0, 16);
  // A folder of its own: viewer.sock goes beside it, and the temp dir is shared by every app.
  return path.join(os.tmpdir(), `lobehub-stream-${hash}`, 'helper.sock');
};

/** Where viewer apps attach: the helper listens on viewer.sock beside helper.sock. */
export const viewerSocketPath = (userDataDir: string) =>
  path.join(path.dirname(helperSocketPath(userDataDir)), 'viewer.sock');

/** Resolves with a link to whoever listens on `socketPath`, or undefined when nobody does. */
export const connectJson = <In, Out>(
  socketPath: string,
  timeoutMs = 2000,
): Promise<JsonLink<In, Out> | undefined> =>
  new Promise((resolve) => {
    const socket = net.connect(socketPath);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(undefined);
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(jsonLink<In, Out>(socket));
    });
    socket.once('error', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(undefined);
    });
  });

/**
 * Listens on `socketPath`. A socket file left by a helper that died is removed; one another live
 * helper still answers on rejects with `EADDRINUSE`, so two helpers never serve one app.
 */
export const listenJson = async <In, Out>(
  socketPath: string,
  onLink: (link: JsonLink<In, Out>) => void,
): Promise<net.Server> => {
  const listen = () =>
    new Promise<net.Server>((resolve, reject) => {
      const server = net.createServer((socket) => onLink(jsonLink<In, Out>(socket)));
      server.once('error', reject);
      server.listen(socketPath, () => {
        server.off('error', reject);
        resolve(server);
      });
    });
  try {
    return await listen();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    const live = await connectJson(socketPath, 500);
    if (live) {
      live.close();
      throw error;
    }
    unlinkSync(socketPath);
    return listen();
  }
};
