import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { ClientSession, StatusCode } from 'boxide';
import { describe, expect, it } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

import { createExecSocketBridge, createExecTcpBridge, runExecStdioBridge } from './execBridge';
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

  const openAuthorizations: (string | undefined)[] = [];

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/exec/open') {
      openAuthorizations.push(req.headers.authorization);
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
    getOpenAuthorizations: () => openAuthorizations,
    getOpenCount: () => seq,
    registerPreIssuedSession: (params: {
      clientToken: string;
      deviceToken: string;
      sessionId: string;
      sessionToken: string;
    }) => {
      const relayPath = `/ws/exec/${params.sessionId}`;
      sessions.set(params.sessionId, {
        clientToken: params.clientToken,
        deviceToken: params.deviceToken,
        pendingForClient: [],
        pendingForDevice: [],
      });
      return {
        clientRelayUrl: `ws://127.0.0.1:${port}${relayPath}?role=client`,
        openMsg: {
          deviceToken: params.deviceToken,
          relayPath,
          sessionId: params.sessionId,
          sessionToken: params.sessionToken,
          type: 'exec_session_open' as const,
        },
      };
    },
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
          void handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} }, [tmp]);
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

async function runViaTcp(
  host: string,
  port: number,
  argv: string[],
): Promise<{ code: number; stdout: string }> {
  const sock = net.connect({ host, port });
  await new Promise<void>((resolve, reject) => {
    sock.once('connect', () => resolve());
    sock.once('error', reject);
  });

  // Intentionally pass an EMPTY token and chunk writes to verify framing +
  // Hello sessionToken injection over TCP.
  const client = new ClientSession({
    capabilities: ['exec', 'exec.pgroup', 'exec.signals.posix', 'fs'],
    end: () => sock.end(),
    implementation: { name: 'test-tcp-client', version: '1.0' },
    token: new Uint8Array(0),
    write: (bytes) => {
      if (sock.destroyed) return;
      const buf = Buffer.from(bytes);
      for (let i = 0; i < buf.length; i += 5) {
        sock.write(buf.subarray(i, i + 5));
      }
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

describe('createExecTcpBridge (TCP host:port <-> ExecRelayDO)', () => {
  it('bridges RBEP frames over TCP with pre-issued relay credentials and injects Hello sessionToken', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'lh-tcp-bridge-'));
    const relay = await startMockExecRelay();
    try {
      const sessionToken = '11223344556677889900aabbccddeeff';
      const clientToken = 'ephemeral-tcp-client-tok';
      const { clientRelayUrl, openMsg } = relay.registerPreIssuedSession({
        clientToken,
        deviceToken: 'ephemeral-tcp-device-tok',
        sessionId: 'sess-tcp-preissued-1',
        sessionToken,
      });

      const deviceServed = handleExecSessionOpen(
        relay.url,
        openMsg,
        { error: () => {}, info: () => {} },
        [tmp],
      );

      const bridge = await createExecTcpBridge({
        clientToken,
        host: '127.0.0.1',
        port: 0,
        relayUrl: clientRelayUrl,
        sessionToken,
      });

      try {
        expect(bridge.host).toBe('127.0.0.1');
        expect(bridge.port).toBeGreaterThan(0);

        const result = await runViaTcp(bridge.host, bridge.port, [
          process.execPath,
          '-e',
          'process.stdout.write("tcp-preissued-ok"); process.exit(5);',
        ]);
        expect(result).toEqual({ code: 5, stdout: 'tcp-preissued-ok' });
        expect(relay.getOpenCount()).toBe(0);
      } finally {
        await bridge.close();
      }

      await expect(deviceServed).resolves.toBeUndefined();
    } finally {
      await relay.close();
      rmSync(tmp, { force: true, recursive: true });
    }
  });

  it('bridges sequential TCP RBEP sessions using the standard gateway JWT flow', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'lh-tcp-jwt-'));
    const relay = await startMockExecRelay();
    try {
      relay.setOnOpen((msg) => {
        void handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} }, [tmp]);
      });

      const bridge = await createExecTcpBridge({
        deviceId: 'bridge-dev',
        gatewayUrl: relay.url,
        host: '127.0.0.1',
        port: 0,
        token: 'fake-jwt',
      });

      try {
        const first = await runViaTcp(bridge.host, bridge.port, [
          process.execPath,
          '-e',
          'process.stdout.write("tcp-jwt-1")',
        ]);
        expect(first).toEqual({ code: 0, stdout: 'tcp-jwt-1' });

        const second = await runViaTcp(bridge.host, bridge.port, [
          process.execPath,
          '-e',
          'process.stdout.write("tcp-jwt-2"); process.exit(2);',
        ]);
        expect(second).toEqual({ code: 2, stdout: 'tcp-jwt-2' });
        expect(relay.getOpenCount()).toBe(2);
      } finally {
        await bridge.close();
      }
    } finally {
      await relay.close();
      rmSync(tmp, { force: true, recursive: true });
    }
  });
});

describe('bridge open token', () => {
  it('asks for a fresh open token for every bridged session', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'lh-tcp-token-'));
    const relay = await startMockExecRelay();
    try {
      relay.setOnOpen((msg) => {
        void handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} }, [tmp]);
      });

      let minted = 0;
      const bridge = await createExecTcpBridge({
        deviceId: 'bridge-dev',
        gatewayUrl: relay.url,
        host: '127.0.0.1',
        port: 0,
        token: async () => `exec-token-${++minted}`,
        workspaceId: 'ws-1',
      });

      try {
        for (const n of [1, 2]) {
          await expect(
            runViaTcp(bridge.host, bridge.port, [
              process.execPath,
              '-e',
              `process.stdout.write("s${n}")`,
            ]),
          ).resolves.toEqual({ code: 0, stdout: `s${n}` });
        }
        expect(relay.getOpenAuthorizations()).toEqual([
          'Bearer exec-token-1',
          'Bearer exec-token-2',
        ]);
      } finally {
        await bridge.close();
      }
    } finally {
      await relay.close();
      rmSync(tmp, { force: true, recursive: true });
    }
  });
});

describe('bridge cancellation', () => {
  it('ends a token still waiting for approval when the bridge is aborted', async () => {
    let tokenSignal: AbortSignal | undefined;
    const tokenRequested = Promise.withResolvers<void>();
    const controller = new AbortController();
    const errors: string[] = [];

    const done = runExecStdioBridge({
      deviceId: 'bridge-dev',
      gatewayUrl: 'http://127.0.0.1:9',
      input: new PassThrough(),
      logger: { error: (msg) => errors.push(msg), info: () => {} },
      output: new PassThrough(),
      signal: controller.signal,
      token: (signal) => {
        tokenSignal = signal;
        tokenRequested.resolve();
        return new Promise<string>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
      workspaceId: 'ws-1',
    });

    await tokenRequested.promise;
    controller.abort();
    await done;

    expect(tokenSignal?.aborted).toBe(true);
    expect(errors).toEqual([]);
  });
});

describe('runExecStdioBridge (stdin/stdout <-> ExecRelayDO)', () => {
  it('bridges RBEP frames over stdio with pre-issued relay credentials (no JWT / no /api/exec/open) and injects Hello sessionToken', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'lh-stdio-bridge-'));
    const relay = await startMockExecRelay();
    try {
      const sessionToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
      const clientToken = 'ephemeral-client-tok';
      const { clientRelayUrl, openMsg } = relay.registerPreIssuedSession({
        clientToken,
        deviceToken: 'ephemeral-device-tok',
        sessionId: 'sess-preissued-1',
        sessionToken,
      });

      const deviceServed = handleExecSessionOpen(
        relay.url,
        openMsg,
        { error: () => {}, info: () => {} },
        [tmp],
      );

      const bridgeIn = new PassThrough();
      const bridgeOut = new PassThrough();
      const bridgeDone = runExecStdioBridge({
        clientToken,
        input: bridgeIn,
        output: bridgeOut,
        relayUrl: clientRelayUrl,
        sessionToken,
      });

      // Intentionally pass an EMPTY token and split writes into tiny chunks to
      // verify both length-prefixed framing and Hello sessionToken injection.
      const client = new ClientSession({
        capabilities: ['exec', 'exec.pgroup', 'exec.signals.posix', 'fs'],
        end: () => bridgeIn.end(),
        implementation: { name: 'test-stdio-client', version: '1.0' },
        token: new Uint8Array(0),
        write: (bytes) => {
          const buf = Buffer.from(bytes);
          for (let i = 0; i < buf.length; i += 3) {
            bridgeIn.write(buf.subarray(i, i + 3));
          }
        },
      });
      bridgeOut.on('data', (chunk: Buffer) => client.data(chunk));
      bridgeOut.on('close', () => client.transportEnded());

      const welcome = await client.connect();
      expect(welcome.capabilities).toContain('exec');
      expect(welcome.capabilities).toContain('fs');

      const proc = client.exec([
        process.execPath,
        '-e',
        'process.stdout.write("stdio-preissued-ok"); process.exit(3);',
      ]);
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

      expect({ code: status.code, stdout }).toEqual({ code: 3, stdout: 'stdio-preissued-ok' });
      expect(relay.getOpenCount()).toBe(0);

      await expect(bridgeDone).resolves.toBeUndefined();
      await expect(deviceServed).resolves.toBeUndefined();
    } finally {
      await relay.close();
      rmSync(tmp, { force: true, recursive: true });
    }
  });

  it('bridges RBEP frames over stdio using the standard gateway JWT flow', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'lh-stdio-jwt-'));
    const relay = await startMockExecRelay();
    try {
      relay.setOnOpen((msg) => {
        void handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} }, [tmp]);
      });

      const bridgeIn = new PassThrough();
      const bridgeOut = new PassThrough();
      const bridgeDone = runExecStdioBridge({
        deviceId: 'bridge-dev',
        gatewayUrl: relay.url,
        input: bridgeIn,
        output: bridgeOut,
        token: 'fake-jwt',
      });

      const client = new ClientSession({
        capabilities: ['exec'],
        end: () => bridgeIn.end(),
        implementation: { name: 'test-stdio-jwt-client', version: '1.0' },
        token: new Uint8Array(0),
        write: (bytes) => bridgeIn.write(bytes),
      });
      bridgeOut.on('data', (chunk: Buffer) => client.data(chunk));
      bridgeOut.on('close', () => client.transportEnded());

      await client.connect();
      const proc = client.exec([process.execPath, '-e', 'process.stdout.write("stdio-jwt-ok")']);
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

      expect({ code: status.code, stdout }).toEqual({ code: 0, stdout: 'stdio-jwt-ok' });
      expect(relay.getOpenCount()).toBe(1);
      await expect(bridgeDone).resolves.toBeUndefined();
    } finally {
      await relay.close();
      rmSync(tmp, { force: true, recursive: true });
    }
  });

  it('rejects when opening the relay fails so --stdio exits non-zero', async () => {
    const relay = await startMockExecRelay();
    try {
      const bridgeIn = new PassThrough();
      const bridgeOut = new PassThrough();
      const errors: string[] = [];

      await expect(
        runExecStdioBridge({
          clientToken: 'wrong-client-token',
          input: bridgeIn,
          logger: { error: (msg) => errors.push(msg), info: () => {} },
          output: bridgeOut,
          relayUrl: `${relay.url.replace(/^http/, 'ws')}/ws/exec/nonexistent?role=client`,
          sessionToken: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
        }),
      ).rejects.toThrow();

      expect(errors.length).toBeGreaterThan(0);
    } finally {
      await relay.close();
    }
  });

  it('rejects when sessionToken is not a valid even-length hex string', async () => {
    const relay = await startMockExecRelay();
    try {
      const clientToken = 'ephemeral-client-tok-badhex';
      const { clientRelayUrl } = relay.registerPreIssuedSession({
        clientToken,
        deviceToken: 'ephemeral-device-tok-badhex',
        sessionId: 'sess-badhex-1',
        sessionToken: 'not-valid-hex!',
      });

      const bridgeIn = new PassThrough();
      const bridgeOut = new PassThrough();

      await expect(
        runExecStdioBridge({
          clientToken,
          input: bridgeIn,
          output: bridgeOut,
          relayUrl: clientRelayUrl,
          sessionToken: 'not-valid-hex!',
        }),
      ).rejects.toThrow(/Invalid sessionToken/);
    } finally {
      await relay.close();
    }
  });
});
