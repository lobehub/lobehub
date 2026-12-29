import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRootResolver, ExecutorServer } from 'boxide';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocketClient, { type WebSocket, WebSocketServer } from 'ws';

import { executeRemoteDeviceCommand } from '../commands/remoteExec';
import { cliClientHeaders } from '../constants/clientIdentity';
import {
  buildExecRelayWebSocketOptions,
  handleExecSessionOpen,
  openDirectExecRelayConnection,
  openExecRelayConnection,
  runRemoteDeviceContext,
  runRemoteDeviceExec,
} from './execRelay';

/**
 * In-process relay mirroring `device-gateway`'s `POST /api/exec/open` +
 * `ExecRelayDO` (`/ws/exec/:sessionId?role=client|device`).
 */
async function startMockExecRelay(runContext?: {
  operationId: string;
  topicId: string;
  runToken: string;
  sourceToken: string;
  contextError?: { code: 'FORBIDDEN' | 'NOT_FOUND'; message: string };
}) {
  let contextRequests = 0;
  let execOpens = 0;
  const topicEdits: string[] = [];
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
    if (runContext && req.url?.startsWith('/trpc/lambda/config.getGlobalConfig')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          result: {
            data: {
              json: {
                serverConfig: {
                  deviceGatewayUrl:
                    'http://127.0.0.1:' + (server.address() as net.AddressInfo).port,
                },
              },
            },
          },
        }),
      );
      return;
    }
    if (runContext && req.url === '/trpc/lambda/device.mintDeviceRunContext') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        contextRequests++;
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8')).json;
        if (
          req.headers['oidc-auth'] !== runContext.sourceToken ||
          input.operationId !== runContext.operationId ||
          input.topicId !== runContext.topicId ||
          input.deviceId !== 'test-dev'
        ) {
          res.writeHead(403).end();
          return;
        }
        if (runContext.contextError) {
          const { code, message } = runContext.contextError;
          res.writeHead(code === 'NOT_FOUND' ? 404 : 403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                json: {
                  code: code === 'NOT_FOUND' ? -32004 : -32003,
                  data: {
                    code,
                    httpStatus: code === 'NOT_FOUND' ? 404 : 403,
                    path: 'device.mintDeviceRunContext',
                  },
                  message,
                },
              },
            }),
          );
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            result: {
              data: {
                json: {
                  agentId: 'agent-e2e',
                  deviceId: 'test-dev',
                  model: 'model-e2e',
                  operationId: runContext.operationId,
                  provider: 'provider-e2e',
                  runToken: runContext.runToken,
                  topicId: runContext.topicId,
                  workspaceId: '',
                },
              },
            },
          }),
        );
      });
      return;
    }
    if (runContext && req.url === '/trpc/lambda/topic.updateTopic') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8')).json;
        if (
          req.headers['oidc-auth'] !== runContext.runToken ||
          input.id !== runContext.topicId ||
          input.value.title !== 'context-e2e'
        ) {
          res.writeHead(403).end();
          return;
        }
        topicEdits.push(input.value.title);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ result: { data: { json: {} } } }));
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/api/exec/open') {
      execOpens++;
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
        for (const msg of sess.pendingForClient.splice(0)) ws.send(msg, { binary: true });
      } else {
        sess.device = ws;
        for (const msg of sess.pendingForDevice.splice(0)) ws.send(msg, { binary: true });
      }
      ws.on('message', (data, isBinary) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (!isBinary) textFrames.push({ from: role, text: buf.toString('utf8') });
        const peer = role === 'client' ? sess.device : sess.client;
        if (peer && peer.readyState === peer.OPEN) {
          peer.send(buf, { binary: isBinary });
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
    getContextRequests: () => contextRequests,
    getExecOpens: () => execOpens,
    textFrames,
    topicEdits,
    url: `http://127.0.0.1:${port}`,
  };
}

describe('execRelay end-to-end (client <-> relay <-> device)', () => {
  it('exec opens a real remote child with delegated context instead of the source login', async () => {
    const sourceToken = [
      'header',
      Buffer.from(
        JSON.stringify({
          sub: 'test-user',
          purpose: 'cli-sandbox',
          device_exec_operation_id: 'op-e2e',
          device_exec_workspace_id: 'personal',
        }),
      ).toString('base64url'),
      'signature',
    ].join('.');
    const context = {
      operationId: 'op-e2e',
      topicId: 'topic-e2e',
      runToken: 'delegated-fixture',
      sourceToken,
    };
    const relay = await startMockExecRelay(context);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    try {
      for (const [key, value] of Object.entries({
        LOBEHUB_JWT: sourceToken,
        LOBEHUB_OPERATION_ID: context.operationId,
        LOBEHUB_SERVER: relay.url,
        LOBEHUB_TOPIC_ID: context.topicId,
        LOBEHUB_WORKSPACE_ID: '',
      }))
        vi.stubEnv(key, value);
      relay.setOnOpen((msg) => {
        handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} });
      });
      await executeRemoteDeviceCommand({
        agentFiles: false,
        argv: [
          '/bin/sh',
          '-c',
          'test "$LOBEHUB_TOPIC_ID" = topic-e2e && test "$LOBEHUB_OPERATION_ID" = op-e2e && test "$LOBEHUB_JWT" = delegated-fixture && test "$LOBEHUB_DEVICE_ID" = test-dev && test "$CUSTOM" = visible && exec bun "$1" topic edit "$LOBEHUB_TOPIC_ID" --title context-e2e',
          'sh',
          fileURLToPath(new URL('../index.ts', import.meta.url)),
        ],
        deviceId: 'test-dev',
        env: { CUSTOM: 'visible' },
        tty: false,
      });
      expect(exitSpy).toHaveBeenCalledWith(0);
      expect(relay.topicEdits).toEqual(['context-e2e']);
    } finally {
      exitSpy.mockRestore();
      vi.unstubAllEnvs();
      await relay.close();
    }
  });

  it.each([
    {
      code: 'NOT_FOUND' as const,
      message: 'No "mutation"-procedure on path "device.mintDeviceRunContext"',
      expectedExit: 0,
      expectedOpens: 1,
    },
    {
      code: 'FORBIDDEN' as const,
      message: 'The operation is not active in the caller scope.',
      expectedExit: 1,
      expectedOpens: 0,
    },
    {
      code: 'NOT_FOUND' as const,
      message: 'Device not found.',
      expectedExit: 1,
      expectedOpens: 0,
    },
  ])(
    'new CLI with older/denying server: $message',
    async ({ code, message, expectedExit, expectedOpens }) => {
      const sourceToken = [
        'header',
        Buffer.from(
          JSON.stringify({
            sub: 'test-user',
            purpose: 'cli-sandbox',
            device_exec_operation_id: 'op-e2e',
            device_exec_workspace_id: 'personal',
          }),
        ).toString('base64url'),
        'signature',
      ].join('.');
      const relay = await startMockExecRelay({
        contextError: { code, message },
        operationId: 'op-e2e',
        topicId: 'topic-e2e',
        runToken: 'delegated-fixture',
        sourceToken,
      });
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      try {
        vi.stubEnv('LOBEHUB_DEVICE_POOL', '0');
        vi.stubEnv('LOBEHUB_JWT', sourceToken);
        vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-e2e');
        vi.stubEnv('LOBEHUB_SERVER', relay.url);
        vi.stubEnv('LOBEHUB_TOPIC_ID', 'topic-e2e');
        vi.stubEnv('LOBEHUB_WORKSPACE_ID', '');
        relay.setOnOpen((msg) => {
          handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} });
        });
        await executeRemoteDeviceCommand({
          agentFiles: false,
          argv: [
            '/bin/sh',
            '-c',
            'test "$CUSTOM" = visible && test "$LOBEHUB_OPERATION_ID" = op-e2e && test "$LOBEHUB_TOPIC_ID" = topic-e2e && test -z "$LOBEHUB_JWT" && test -z "$LOBEHUB_JWT_FILE" && ! bun "$1" topic edit "$LOBEHUB_TOPIC_ID" --title context-e2e',
            'sh',
            fileURLToPath(new URL('../index.ts', import.meta.url)),
          ],
          deviceId: 'test-dev',
          env: { CUSTOM: 'visible' },
          tty: false,
        });
        expect(exitSpy).toHaveBeenCalledWith(expectedExit);
        expect(relay.getContextRequests()).toBe(1);
        expect(relay.getExecOpens()).toBe(expectedOpens);
        expect(relay.topicEdits).toEqual([]);
      } finally {
        exitSpy.mockRestore();
        vi.unstubAllEnvs();
        await relay.close();
      }
    },
  );

  it.each([true, false])(
    'old-issuer or ordinary login against a new server (agent run: %s)',
    async (agentRun) => {
      const sourceToken = [
        'header',
        Buffer.from(
          JSON.stringify({
            sub: 'test-user',
            purpose: agentRun ? 'cli-sandbox' : 'ordinary-oauth',
          }),
        ).toString('base64url'),
        'signature',
      ].join('.');
      const relay = await startMockExecRelay({
        operationId: 'op-e2e',
        topicId: 'topic-e2e',
        runToken: 'delegated-fixture',
        sourceToken,
      });
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      try {
        vi.stubEnv('LOBEHUB_DEVICE_POOL', '0');
        vi.stubEnv('LOBEHUB_JWT', sourceToken);
        vi.stubEnv('LOBEHUB_OPERATION_ID', agentRun ? 'op-e2e' : '');
        vi.stubEnv('LOBEHUB_TOPIC_ID', agentRun ? 'topic-e2e' : '');
        vi.stubEnv('LOBEHUB_SERVER', relay.url);
        vi.stubEnv('LOBEHUB_WORKSPACE_ID', '');
        relay.setOnOpen((msg) => {
          handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} });
        });
        await executeRemoteDeviceCommand({
          agentFiles: false,
          argv: ['/bin/sh', '-c', 'test "$CUSTOM" = visible'],
          deviceId: 'test-dev',
          env: { CUSTOM: 'visible' },
          tty: false,
        });
        expect(exitSpy).toHaveBeenCalledWith(0);
        expect(relay.getContextRequests()).toBe(0);
        expect(relay.getExecOpens()).toBe(1);
      } finally {
        exitSpy.mockRestore();
        vi.unstubAllEnvs();
        await relay.close();
      }
    },
  );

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
    expect(withProxy.agent).toBeInstanceOf(http.Agent);
    expect(withProxy.headers).toEqual({ ...cliClientHeaders, Authorization: 'Bearer client-tok' });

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

describe('execRelay native RBEP extensions & openFs context', () => {
  let base: string;
  let stderr: string;

  beforeEach(async () => {
    base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-agent-files-rbep-')));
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
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_rbep_e2e');

    const repo = path.join(base, 'repo');
    await mkdir(path.join(repo, '.git'), { recursive: true });
    await writeFile(path.join(repo, 'AGENTS.md'), 'root rules: use pnpm');
    await mkdir(path.join(repo, 'pkg', '.agents', 'skills', 'deploy'), { recursive: true });
    await mkdir(path.join(repo, 'pkg', '.claude', 'skills', 'review'), { recursive: true });
    await writeFile(path.join(repo, 'pkg', 'AGENTS.md'), 'pkg rules: run vitest');
    await writeFile(path.join(repo, 'pkg', 'AGENTS.override.md'), 'pkg override: skip e2e');
    await writeFile(
      path.join(repo, 'pkg', '.agents', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Deploy the package\n---\nSteps\n',
    );
    await writeFile(
      path.join(repo, 'pkg', '.claude', 'skills', 'review', 'SKILL.md'),
      '---\nname: review\ndescription: Review PR changes\n---\nChecklist\n',
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(base, { force: true, recursive: true });
  });

  it('delivers agent files via native RBEP extension (zero WebSocket text frames) and deduplicates per conversation', async () => {
    const relay = await startMockExecRelay();
    try {
      relay.setOnOpen((msg) => {
        handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} }, [base]);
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
      expect(relay.textFrames).toEqual([]);
      expect(stderr).toContain('<device_agent_files device="test-dev">');
      expect(stderr).toContain('root rules: use pnpm');
      expect(stderr).toContain('pkg rules: run vitest');
      expect(stderr).toContain('pkg override: skip e2e');
      expect(stderr).toContain('<skill name="deploy"');
      expect(stderr).toContain('>Deploy the package</skill>');
      expect(stderr).toContain('<skill name="review"');
      expect(stderr).toContain('>Review PR changes</skill>');

      stderr = '';
      expect(await run()).toBe(0);
      expect(relay.textFrames).toEqual([]);
      expect(stderr).not.toContain('pkg rules: run vitest');
      expect(stderr).toContain('<already_shown>');
    } finally {
      await relay.close();
    }
  });

  it('remains backward compatible with a device that does not advertise extensions', async () => {
    const relay = await startMockExecRelay();
    try {
      relay.setOnOpen((msg) => {
        const server = new ExecutorServer({
          checkToken: () => true,
          exec: { termGraceMs: 2000 },
          fs: { resolveRoot: createRootResolver([base]), resumeMs: 30_000 },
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

  it('prefetches remote agent files via RBEP openFs without spawning any shell', async () => {
    const relay = await startMockExecRelay();
    try {
      relay.setOnOpen((msg) => {
        handleExecSessionOpen(relay.url, msg, { error: () => {}, info: () => {} }, [base]);
      });

      const pkgDir = path.join(base, 'repo', 'pkg');
      const result = await runRemoteDeviceContext({
        deviceId: 'test-dev',
        gatewayUrl: relay.url,
        path: pkgDir,
        token: 'fake-jwt',
      });

      expect(result.method).toBe('rbep-openFs');
      expect(result.dirs).toEqual([pkgDir, path.join(base, 'repo')]);
      expect(result.instructions.map((item) => [item.source, item.content])).toEqual([
        ['AGENTS.md', 'root rules: use pnpm'],
        ['AGENTS.md', 'pkg rules: run vitest'],
        ['AGENTS.override.md', 'pkg override: skip e2e'],
      ]);
      expect(result.skills.map((skill) => [skill.name, skill.description])).toEqual([
        ['deploy', 'Deploy the package'],
        ['review', 'Review PR changes'],
      ]);
      expect(relay.textFrames).toEqual([]);
    } finally {
      await relay.close();
    }
  });

  it('sends CLI version headers on POST /api/exec/open and surfaces 426 upgrade guidance cleanly', async () => {
    let seenHeaders: http.IncomingHttpHeaders | undefined;
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/exec/open') {
        seenHeaders = req.headers;
        res.writeHead(426, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            code: 'CLIENT_VERSION_TOO_LOW',
            error:
              'Client version 0.0.500 is below the minimum required version 0.0.520 for /api/exec/open.',
            minimumVersion: '0.0.520',
            upgradeCommand: 'npm i -g @lobehub/cli@latest',
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;

    try {
      await expect(
        openExecRelayConnection({
          deviceId: 'test-dev',
          gatewayUrl: `http://127.0.0.1:${port}`,
          token: 'fake-jwt',
        }),
      ).rejects.toThrow(
        'Upgrade required (426): Client version 0.0.500 is below the minimum required version 0.0.520 for /api/exec/open. Run: npm i -g @lobehub/cli@latest',
      );
      expect(seenHeaders?.['user-agent']).toBe(cliClientHeaders['User-Agent']);
      expect(seenHeaders?.['x-lobe-client-version']).toBe(
        cliClientHeaders['x-lobe-client-version'],
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
