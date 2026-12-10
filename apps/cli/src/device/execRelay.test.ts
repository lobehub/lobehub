import http from 'node:http';

import { describe, expect, it, vi } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

import { handleExecSessionOpen, runRemoteDeviceExec } from './execRelay';

/**
 * In-process relay mirroring `device-gateway`'s `POST /api/exec/open` +
 * `ExecRelayDO` (`/ws/exec/:sessionId?role=client|device`).
 */
async function startMockExecRelay() {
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
      const sessionId = 'sess-e2e-1';
      const clientToken = 'client-tok-1';
      const deviceToken = 'device-tok-1';
      const sessionToken = '0102030405060708090a0b0c0d0e0f10';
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
          deviceId: 'test-dev',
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
    setOnOpen: (fn: NonNullable<typeof onOpen>) => {
      onOpen = fn;
    },
    url: `http://127.0.0.1:${port}`,
  };
}

describe('execRelay end-to-end (client <-> relay <-> device)', () => {
  it('executes a remote command over WebSocket relay and returns its real exit code', async () => {
    const relay = await startMockExecRelay();
    try {
      relay.setOnOpen((msg) => {
        handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} });
      });

      const okCode = await runRemoteDeviceExec({
        argv: ['/bin/sh', '-c', 'echo remote-ok >/dev/null'],
        deviceId: 'test-dev',
        gatewayUrl: relay.url,
        token: 'fake-jwt',
        tty: false,
      });
      expect(okCode).toBe(0);

      const failCode = await runRemoteDeviceExec({
        argv: ['/bin/sh', '-c', 'exit 42'],
        deviceId: 'test-dev',
        gatewayUrl: relay.url,
        token: 'fake-jwt',
        tty: false,
      });
      expect(failCode).toBe(42);
    } finally {
      await relay.close();
    }
  });

  it('settles the device side once the session ends, and reports the handshake', async () => {
    const relay = await startMockExecRelay();
    try {
      let served: Promise<void> | undefined;
      relay.setOnOpen((msg) => {
        served = handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} });
      });

      const onConnected = vi.fn();
      const code = await runRemoteDeviceExec({
        argv: ['/bin/sh', '-c', 'exit 0'],
        deviceId: 'test-dev',
        gatewayUrl: relay.url,
        onConnected,
        token: 'fake-jwt',
        tty: false,
      });

      expect(code).toBe(0);
      expect(onConnected).toHaveBeenCalledTimes(1);
      await expect(served).resolves.toBeUndefined();
    } finally {
      await relay.close();
    }
  });
});
