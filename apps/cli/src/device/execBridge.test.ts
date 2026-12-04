import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { ClientSession, StatusCode } from 'boxide-js';
import { describe, expect, it } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

import { createExecSocketBridge } from './execBridge';
import { handleExecSessionOpen } from './execRelay';

async function startMockExecRelay() {
  let seq = 0;
  const sessions = new Map<
    string,
    {
      client?: WebSocket;
      clientToken: string;
      device?: WebSocket;
      deviceToken: string;
      pendingForClient: Buffer[];
      pendingForDevice: Buffer[];
    }
  >();

  let onOpen:
    | ((msg: {
        deviceToken: string;
        relayPath: string;
        sessionId: string;
        sessionToken: string;
        type: 'exec_session_open';
      }) => void)
    | undefined;

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/exec/open') {
      seq += 1;
      const sessionId = `sess-bridge-${seq}`;
      const clientToken = `client-tok-${seq}`;
      const deviceToken = `device-tok-${seq}`;
      const sessionToken = `${seq.toString(16).padStart(2, '0')}02030405060708090a0b0c0d0e0f10`;
      const relayPath = `/ws/exec/${sessionId}`;
      sessions.set(sessionId, {
        clientToken,
        deviceToken,
        pendingForClient: [],
        pendingForDevice: [],
      });
      onOpen?.({
        deviceToken,
        relayPath,
        sessionId,
        sessionToken,
        type: 'exec_session_open',
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          clientToken,
          deviceId: 'bridge-dev',
          relayPath,
          sessionId,
          sessionToken,
          success: true,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const sessionId = url.pathname.replace('/ws/exec/', '');
    const role = url.searchParams.get('role');
    const sess = sessions.get(sessionId);
    const auth = req.headers.authorization;
    if (
      !sess ||
      (role !== 'client' && role !== 'device') ||
      auth !== `Bearer ${role === 'client' ? sess.clientToken : sess.deviceToken}`
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (role === 'client') {
        sess.client = ws;
        for (const msg of sess.pendingForClient.splice(0)) ws.send(msg, { binary: true });
      } else {
        sess.device = ws;
        for (const msg of sess.pendingForDevice.splice(0)) ws.send(msg, { binary: true });
      }
      ws.on('message', (data) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        const peer = role === 'client' ? sess.device : sess.client;
        if (peer && peer.readyState === peer.OPEN) {
          peer.send(buf, { binary: true });
        } else if (role === 'client') {
          sess.pendingForDevice.push(buf);
        } else {
          sess.pendingForClient.push(buf);
        }
      });
      ws.on('close', () => {
        const peer = role === 'client' ? sess.device : sess.client;
        peer?.close(1000);
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    close: () =>
      new Promise<void>((resolve) => {
        wss.close(() => server.close(() => resolve()));
      }),
    getOpenCount: () => seq,
    setOnOpen: (fn: NonNullable<typeof onOpen>) => {
      onOpen = fn;
    },
    url: `http://127.0.0.1:${port}`,
  };
}

async function runViaUnixSocket(
  socketPath: string,
  argv: string[],
): Promise<{ code: number; stdout: string }> {
  const sock = net.connect(socketPath);
  await new Promise<void>((resolve, reject) => {
    sock.once('connect', () => resolve());
    sock.once('error', reject);
  });

  // Intentionally pass an EMPTY token, matching needy's UnixConnector.
  // The bridge injects the per-session token minted by `/api/exec/open`.
  const client = new ClientSession({
    capabilities: ['exec', 'exec.pgroup', 'exec.signals.posix', 'fs'],
    end: () => sock.end(),
    implementation: { name: 'test-unix-client', version: '1.0' },
    token: new Uint8Array(0),
    write: (bytes) => {
      if (!sock.destroyed) sock.write(bytes);
    },
  });
  sock.on('data', (chunk: Buffer) => client.data(chunk));
  sock.on('close', () => client.transportEnded());
  sock.on('error', () => client.transportEnded());

  const welcome = await client.connect();
  expect(welcome.capabilities).toContain('exec');
  expect(welcome.capabilities).toContain('fs');

  const proc = client.exec(argv);
  const decoder = new TextDecoder();
  let stdout = '';
  const reader = proc.stdout.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    stdout += decoder.decode(value, { stream: true });
  }
  const status = await proc.exited;
  client.close(StatusCode.OK, 'done');
  return { code: status.code ?? 1, stdout };
}

describe.skipIf(process.platform === 'win32')(
  'createExecSocketBridge (lh.sock <-> ExecRelayDO)',
  () => {
    it('injects sessionToken on Hello and bridges sequential Unix-socket RBEP sessions', async () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'lh-bridge-'));
      const socketPath = path.join(tmp, 'lh.sock');
      const relay = await startMockExecRelay();
      try {
        relay.setOnOpen((msg) => {
          handleExecSessionOpen(
            relay.url,
            msg,
            { error: () => {}, info: () => {} },
            { roots: [tmp] },
          );
        });

        const bridge = await createExecSocketBridge({
          deviceId: 'bridge-dev',
          gatewayUrl: relay.url,
          socketPath,
          token: 'fake-jwt',
        });

        try {
          const first = await runViaUnixSocket(socketPath, [
            process.execPath,
            '-e',
            'process.stdout.write("bridge-hello-1")',
          ]);
          expect(first).toEqual({ code: 0, stdout: 'bridge-hello-1' });

          // Second independent Unix socket connection gets a fresh relay session.
          const second = await runViaUnixSocket(socketPath, [
            process.execPath,
            '-e',
            'process.stdout.write("bridge-hello-2"); process.exit(7);',
          ]);
          expect(second).toEqual({ code: 7, stdout: 'bridge-hello-2' });
          expect(relay.getOpenCount()).toBe(2);
        } finally {
          await bridge.close();
        }
      } finally {
        await relay.close();
        rmSync(tmp, { force: true, recursive: true });
      }
    });
  },
);
