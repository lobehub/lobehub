import http from 'node:http';
import net from 'node:net';

import { HttpConnectProxyAgent } from '@lobechat/device-gateway-client';
import { describe, expect, it, vi } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

import {
  buildExecRelayWebSocketOptions,
  handleExecSessionOpen,
  openDirectExecRelayConnection,
  runRemoteDeviceExec,
} from './execRelay';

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

  it('attaches a proxy agent to exec relay WebSocket options when HTTPS_PROXY is set and omits it when unset', () => {
    const withProxy = buildExecRelayWebSocketOptions(
      'wss://device-gateway.lobehub.com/ws/exec/sess-1?role=client',
      'client-tok',
      15_000,
      { HTTPS_PROXY: 'http://proxy.internal:3128' },
    );
    expect(withProxy.agent).toBeInstanceOf(HttpConnectProxyAgent);
    expect(withProxy.headers).toEqual({ Authorization: 'Bearer client-tok' });

    const withoutProxy = buildExecRelayWebSocketOptions(
      'wss://device-gateway.lobehub.com/ws/exec/sess-1?role=client',
      'client-tok',
      15_000,
      {},
    );
    expect(withoutProxy.agent).toBeUndefined();
  });

  it('dials a pre-issued relay WebSocket through HTTP_PROXY via openDirectExecRelayConnection', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const targetPort = (wss.address() as net.AddressInfo).port;

    let seenAuth: string | undefined;
    wss.on('connection', (socket, req) => {
      seenAuth = req.headers.authorization;
      socket.on('message', (data) => socket.send(data, { binary: true }));
    });

    const proxiedTargets: string[] = [];
    const proxyServer = http.createServer((_req, res) => res.writeHead(405).end());
    proxyServer.on('connect', (req, clientSocket, head) => {
      proxiedTargets.push(req.url ?? '');
      const [host, portStr] = (req.url ?? '').split(':');
      const upstream = net.connect(Number(portStr), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxyServer.address() as net.AddressInfo).port;

    const prevHttpProxy = process.env.HTTP_PROXY;
    const prevNoProxy = process.env.NO_PROXY;
    const prevNoProxyLower = process.env.no_proxy;
    process.env.HTTP_PROXY = `http://127.0.0.1:${proxyPort}`;
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;

    try {
      const { sessionToken, ws } = await openDirectExecRelayConnection({
        clientToken: 'ephemeral-client-tok',
        relayUrl: `http://127.0.0.1:${targetPort}/ws/exec/sess-direct?role=client`,
        sessionToken: '0102030405060708090a0b0c0d0e0f10',
      });
      expect(sessionToken).toBe('0102030405060708090a0b0c0d0e0f10');
      expect(seenAuth).toBe('Bearer ephemeral-client-tok');
      expect(proxiedTargets).toEqual([`127.0.0.1:${targetPort}`]);
      ws.close(1000);
    } finally {
      if (prevHttpProxy === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = prevHttpProxy;
      if (prevNoProxy === undefined) delete process.env.NO_PROXY;
      else process.env.NO_PROXY = prevNoProxy;
      if (prevNoProxyLower === undefined) delete process.env.no_proxy;
      else process.env.no_proxy = prevNoProxyLower;
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
});
