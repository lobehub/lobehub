import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createRootResolver, ExecutorServer } from 'boxide-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocketClient, { type WebSocket, WebSocketServer } from 'ws';

import { preloadAgentFilesScanner } from './execAgentFiles';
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
      pendingForClient: { data: Buffer; isBinary: boolean }[];
      pendingForDevice: { data: Buffer; isBinary: boolean }[];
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

  const textFrames: { from: string; text: string }[] = [];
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
        for (const msg of sess.pendingForClient.splice(0))
          ws.send(msg.data, { binary: msg.isBinary });
      } else {
        sess.device = ws;
        for (const msg of sess.pendingForDevice.splice(0))
          ws.send(msg.data, { binary: msg.isBinary });
      }
      // Like `ExecRelayDO`, frames keep their type: text stays text.
      ws.on('message', (data, isBinary) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (!isBinary) textFrames.push({ from: role, text: buf.toString('utf8') });
        const peer = role === 'client' ? sess.device : sess.client;
        if (peer && peer.readyState === peer.OPEN) {
          peer.send(buf, { binary: isBinary });
        } else if (role === 'client') {
          sess.pendingForDevice.push({ data: buf, isBinary });
        } else {
          sess.pendingForClient.push({ data: buf, isBinary });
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
    textFrames,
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

describe('execRelay agent files', () => {
  let base: string;
  let stderr: string;

  beforeEach(async () => {
    base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-agent-files-e2e-')));
    vi.spyOn(os, 'homedir').mockReturnValue(path.join(base, 'home'));
    stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      stderr += String(chunk);
      const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
      done?.();
      return true;
    }) as never);
    // An agent captures stderr; a person at a terminal is never sent agent files.
    Object.defineProperty(process.stderr, 'isTTY', { configurable: true, value: false });
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_e2e');

    const repo = path.join(base, 'repo');
    await mkdir(path.join(repo, '.git'), { recursive: true });
    await writeFile(path.join(repo, 'AGENTS.md'), 'root rules');
    await mkdir(path.join(repo, 'pkg', '.agents', 'skills', 'deploy'), { recursive: true });
    await writeFile(path.join(repo, 'pkg', 'AGENTS.md'), 'pkg rules');
    await writeFile(
      path.join(repo, 'pkg', '.agents', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Deploy the package\n---\nSteps\n',
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(base, { force: true, recursive: true });
  });

  it('returns the rules of the directory a command cd-s into, once per conversation', async () => {
    const relay = await startMockExecRelay();
    try {
      relay.setOnOpen((msg) => {
        handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} });
      });
      const run = () =>
        runRemoteDeviceExec({
          argv: ['/bin/sh', '-c', `cd ${path.join(base, 'repo', 'pkg')} && true`],
          deviceId: 'test-dev',
          gatewayUrl: relay.url,
          token: 'fake-jwt',
          tty: false,
        });

      expect(await run()).toBe(0);
      expect(stderr).toContain('<device_agent_files device="test-dev">');
      expect(stderr).toContain('root rules');
      expect(stderr).toContain('pkg rules');
      expect(stderr).toContain('- deploy: Deploy the package');

      stderr = '';
      expect(await run()).toBe(0);
      expect(stderr).not.toContain('pkg rules');
      expect(stderr).toContain('Already shown earlier in this conversation');
    } finally {
      await relay.close();
    }
  });

  it('answers no request from a peer that has not proved the session token', async () => {
    const relay = await startMockExecRelay();
    try {
      let served: Promise<void> | undefined;
      relay.setOnOpen((msg) => {
        served = handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} });
      });
      const opened = (await (
        await fetch(`${relay.url}/api/exec/open`, { method: 'POST' })
      ).json()) as { clientToken: string; relayPath: string };
      // Warm the scanner so an ungated device would answer well within the wait.
      await preloadAgentFilesScanner();
      // Holds the relay credential but never sends an RBEP Hello.
      const ws = new WebSocketClient(
        `${relay.url.replace('http', 'ws')}${opened.relayPath}?role=client`,
        { headers: { Authorization: `Bearer ${opened.clientToken}` } },
      );
      await new Promise((resolve) => ws.once('open', resolve));
      ws.send(
        JSON.stringify({
          argv: ['cat', path.join(base, 'repo', 'pkg', 'AGENTS.md')],
          type: 'agent_files_request',
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      ws.close(1000);
      await served;

      expect(relay.textFrames.filter((frame) => frame.from === 'device')).toEqual([]);
    } finally {
      await relay.close();
    }
  });

  it('sends no text frame to a device that does not grant the capability', async () => {
    const relay = await startMockExecRelay();
    try {
      // A device on a release before agent files: a plain RBEP server.
      relay.setOnOpen((msg) => {
        const server = new ExecutorServer({
          checkToken: () => true,
          exec: { termGraceMs: 2000 },
          fs: { resolveRoot: createRootResolver([os.tmpdir()]), resumeMs: 30_000 },
          implementation: { name: '@lobehub/cli', version: '0.0.0' },
        });
        const ws = new WebSocketClient(
          `${relay.url.replace('http', 'ws')}${msg.relayPath}?role=device`,
          {
            headers: { Authorization: `Bearer ${msg.deviceToken}` },
          },
        );
        let session: ReturnType<ExecutorServer['session']> | undefined;
        ws.on('open', () => {
          session = server.session({
            end: () => ws.close(1000),
            write: (bytes) => ws.send(bytes, { binary: true }),
          });
        });
        ws.on('message', (data) => session?.message(new Uint8Array(data as Buffer)));
        ws.on('close', () => session?.transportEnded());
      });

      const code = await runRemoteDeviceExec({
        argv: ['/bin/sh', '-c', `cd ${path.join(base, 'repo')} && exit 3`],
        deviceId: 'test-dev',
        gatewayUrl: relay.url,
        token: 'fake-jwt',
        tty: false,
      });

      expect(code).toBe(3);
      expect(relay.textFrames).toEqual([]);
      expect(stderr).not.toContain('device_agent_files');
    } finally {
      await relay.close();
    }
  });
});
