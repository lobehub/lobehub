import { type ChildProcess, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

/** Everything runs on loopback: one application server and one gateway per engine. */

interface GatewayConnection {
  auth: any;
  closed: boolean;
  messages: any[];
  query: URLSearchParams;
  socket: WebSocket;
}

const WAIT = { interval: 25, timeout: 12_000 };
const TAKEOVER = 'Replaced by new connection';

const servers: Server[] = [];
const children: ChildProcess[] = [];
let home: string;

const listen = async (server: Server) => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const jwt = [{ alg: 'none', typ: 'JWT' }, { sub: 'test-user' }]
  .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
  .concat('signature')
  .join('.');

const startGateway = async () => {
  const connections: GatewayConnection[] = [];
  const gateway = {
    connections,
    /** The verdict the next handshakes get. */
    reject: undefined as string | undefined,
    live: (workspaceId?: string) =>
      connections.filter(
        (item) => !item.closed && item.query.get('workspaceId') === (workspaceId ?? null),
      ),
    url: '',
  };
  const server = createServer();
  new WebSocketServer({ server }).on('connection', (socket, request) => {
    const item: GatewayConnection = {
      auth: undefined,
      closed: false,
      messages: [],
      query: new URL(request.url ?? '', 'http://gateway').searchParams,
      socket,
    };
    socket.on('close', () => (item.closed = true));
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw));
      item.messages.push(message);
      if (message.type === 'auth') {
        item.auth = message;
        connections.push(item);
        socket.send(
          JSON.stringify(
            gateway.reject
              ? { reason: gateway.reject, type: 'auth_failed' }
              : { type: 'auth_success' },
          ),
        );
      }
      if (message.type === 'heartbeat') socket.send(JSON.stringify({ type: 'heartbeat_ack' }));
      if (message.type === 'device_metrics')
        socket.send(JSON.stringify({ batchId: message.batchId, type: 'device_metrics_ack' }));
    });
  });
  gateway.url = await listen(server);
  return gateway;
};

type Gateway = Awaited<ReturnType<typeof startGateway>>;

const reply = async (connection: GatewayConnection, request: any) => {
  connection.socket.send(JSON.stringify(request));
  const id = request.requestId;
  return vi.waitFor(() => {
    const answer = connection.messages.find(
      (message) => message.requestId === id && message.type !== request.type,
    );
    expect(answer).toBeDefined();
    return answer;
  }, WAIT);
};

const command = (requestId: string, text: string) => ({
  requestId,
  toolCall: {
    apiName: 'runCommand',
    arguments: JSON.stringify({ command: text }),
    identifier: 'lobe-local-system',
  },
  type: 'tool_call_request',
});

describe.skipIf(process.platform === 'win32')('lh connect next to the Go gateway', () => {
  let legacy: Gateway;
  let go: Gateway;
  let serverUrl: string;
  let requests: { body: any; headers: Record<string, any>; path: string }[];
  let devices: { deviceId: string; registered: boolean }[];
  let ticketStatus: number;

  beforeEach(async () => {
    [legacy, go] = [await startGateway(), await startGateway()];
    requests = [];
    devices = [];
    ticketStatus = 200;
    home = await mkdtemp(path.join(os.tmpdir(), 'lobehub-cli-go-gateway-'));
    // The machine's real Codex would be probed on every connect.
    await mkdir(path.join(home, 'bin'));
    await writeFile(path.join(home, 'bin', 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    serverUrl = await listen(
      createServer(async (request, response) => {
        let raw = '';
        for await (const chunk of request) raw += chunk;
        const url = request.url ?? '';
        requests.push({ body: raw && JSON.parse(raw), headers: request.headers, path: url });
        response.setHeader('Content-Type', 'application/json');
        if (url === '/api/loop/v1/tickets/device') {
          response.statusCode = ticketStatus;
          response.end(
            JSON.stringify({
              expiresAtMs: Date.now() + 60_000,
              gatewayUrl: go.url,
              token: `ticket-${requests.length}`,
            }),
          );
          return;
        }
        const data = url.includes('config.getGlobalConfig')
          ? { serverConfig: { deviceGatewayUrl: legacy.url } }
          : url.includes('device.listDevices')
            ? devices
            : url.includes('device.mintWorkspaceConnectToken')
              ? { token: 'workspace-token', workspaceId: 'ws-1' }
              : null;
        response.end(JSON.stringify({ result: { data: { json: data } } }));
      }),
    );
  });

  const exited = (child: ChildProcess) =>
    new Promise<number | null>((resolve) => {
      if (child.exitCode === null && child.signalCode === null) child.once('exit', resolve);
      else resolve(child.exitCode);
    });

  afterEach(async () => {
    for (const child of children.splice(0)) {
      child.kill('SIGKILL');
      await exited(child);
    }
    for (const { connections } of [legacy, go])
      for (const { socket } of connections) socket.terminate();
    await Promise.all(
      servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
    );
    await rm(home, { force: true, maxRetries: 5, recursive: true, retryDelay: 200 });
  });

  const start = (...args: string[]) => {
    const inherited = Object.entries(process.env).filter(([name]) => !/^(?:LOBE|LH_)/.test(name));
    const child = spawn(
      'bun',
      [path.resolve(import.meta.dirname, '../index.ts'), 'connect', ...args],
      {
        env: {
          ...Object.fromEntries(inherited),
          HOME: home,
          LOBEHUB_CLI_HOME: '.lobehub',
          LOBEHUB_JWT: jwt,
          LOBEHUB_SERVER: serverUrl,
          PATH: `${path.join(home, 'bin')}:${process.env.PATH}`,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    children.push(child);
    let output = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += String(chunk)));
    return { child, output: () => output };
  };
  const startBoth = (...args: string[]) => start('--gateway-engine', 'go-v1', ...args);
  const connected = async (gateway: Gateway, workspaceId?: string, dials = 1) =>
    vi.waitFor(() => {
      const [current] = gateway.live(workspaceId);
      expect(current).toBeDefined();
      const all = gateway.connections.filter(
        ({ query }) => query.get('workspaceId') === (workspaceId ?? null),
      );
      expect(all.length).toBeGreaterThanOrEqual(dials);
      return current;
    }, WAIT);
  const status = async () =>
    JSON.parse(await readFile(path.join(home, '.lobehub', 'daemon.status.json'), 'utf8'));
  const count = (name: string) => requests.filter((request) => request.path.includes(name)).length;
  const enroll = async () => {
    const answer = await reply(await connected(legacy), {
      method: 'enrollWorkspace',
      params: { token: 'share-token', workspaceId: 'ws-1' },
      requestId: 'enroll',
      type: 'rpc_request',
    });
    expect(answer.result.success).toBe(true);
    return answer.result.data.deviceId as string;
  };

  it('stays on the device gateway alone when no engine is set', async () => {
    const { output } = start();
    const main = await connected(legacy);
    expect((await reply(main, command('r1', 'printf main'))).result.content).toContain('main');

    expect(go.connections).toHaveLength(0);
    expect(count('/tickets/')).toBe(0);
    expect(main.auth.capabilities).toBeUndefined();
    expect(await status()).toMatchObject({ connectionStatus: 'connected', gatewayUrl: legacy.url });
    expect(await status()).not.toHaveProperty('goGateway');
    expect(output()).not.toContain('Go gateway');
  }, 30_000);

  it('serves both gateways as one device and answers each on its own connection', async () => {
    startBoth();
    const [main, second] = [await connected(legacy), await connected(go)];

    expect(second.query.get('deviceId')).toBe(main.query.get('deviceId'));
    expect(second.query.get('connectionId')).toBe(main.query.get('connectionId'));
    expect(main.query.get('engine')).toBeNull();
    expect(main.auth).toMatchObject({ token: jwt });
    expect(main.auth.capabilities).toBeUndefined();
    expect(second.auth.token).toMatch(/^ticket-/);
    expect(second.auth.capabilities).toMatchObject({
      loopDirectoryV1: true,
      loopFileVersionV1: true,
      loopMcpV1: true,
      loopSkillV1: true,
      terminalRpc: true,
    });

    // The same request id from two gateways names two different calls.
    const [one, two] = await Promise.all([
      reply(main, command('same', 'printf from-legacy')),
      reply(second, command('same', 'printf from-go')),
    ]);
    expect(one.result.content).toContain('from-legacy');
    expect(two.result.content).toContain('from-go');
    expect(main.messages.filter((item) => item.type === 'tool_call_response')).toHaveLength(1);
    expect(second.messages.filter((item) => item.type === 'tool_call_response')).toHaveLength(1);

    await vi.waitFor(async () => {
      expect(await status()).toMatchObject({
        connectionStatus: 'connected',
        gatewaySource: 'server',
        gatewayUrl: legacy.url,
        goGateway: { connectionStatus: 'connected', gatewayUrl: go.url },
      });
    }, WAIT);
  }, 30_000);

  it('does the work of a connect once, not once per gateway', async () => {
    startBoth();
    const [, second] = [await connected(legacy), await connected(go)];
    await vi.waitFor(() => expect(count('device.drainWorktreeCleanups')).toBe(1), WAIT);

    second.socket.terminate();
    const again = await connected(go, undefined, 2);
    expect((await reply(again, command('r1', 'printf back'))).result.success).toBe(true);
    expect(count('device.drainWorktreeCleanups')).toBe(1);
    expect(count('device.register')).toBe(1);
  }, 30_000);

  it('keeps each connection up when the other one drops', async () => {
    startBoth();
    const [main, second] = [await connected(legacy), await connected(go)];

    second.socket.terminate();
    await connected(go, undefined, 2);
    expect(main.closed).toBe(false);

    const current = go.live()[0];
    main.socket.terminate();
    await connected(legacy, undefined, 2);
    expect(current.closed).toBe(false);
    expect((await reply(current, command('r1', 'printf go'))).result.content).toContain('go');
  }, 30_000);

  it('goes on without a ticket, or with one the Go gateway rejects, and gets it later', async () => {
    go.reject = 'invalid device ticket';
    const { child } = startBoth();
    const main = await connected(legacy);
    await vi.waitFor(() => expect(go.connections).toHaveLength(1), WAIT);
    expect((await reply(main, command('r1', 'printf main'))).result.success).toBe(true);

    ticketStatus = 403;
    go.reject = undefined;
    const before = count('/tickets/device');
    // The client gives up on a rejected credential, so this dial is the keeper's.
    await vi.waitFor(() => expect(count('/tickets/device')).toBeGreaterThan(before), WAIT);
    expect(child.exitCode).toBeNull();
    ticketStatus = 200;
    await connected(go);
    expect(main.closed).toBe(false);
    expect(legacy.connections).toHaveLength(1);
  }, 40_000);

  it('leaves a Go connection that another process took over to that process', async () => {
    const { child, output } = startBoth();
    const [main, second] = [await connected(legacy), await connected(go)];
    second.socket.close(1000, TAKEOVER);
    await vi.waitFor(() => expect(output()).toContain('taken over'), WAIT);

    // An ordinary drop is dialled again after a second.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(go.connections).toHaveLength(1);
    expect(child.exitCode).toBeNull();
    expect((await reply(main, command('r1', 'printf main'))).result.success).toBe(true);
  }, 30_000);

  it('ends both connections with the process, also when the main one is taken over', async () => {
    const first = startBoth();
    const [main, second] = [await connected(legacy), await connected(go)];
    first.child.kill('SIGTERM');
    expect(await exited(first.child)).toBe(0);
    await vi.waitFor(() => expect([main.closed, second.closed]).toEqual([true, true]), WAIT);

    const next = startBoth();
    const taken = await connected(legacy, undefined, 2);
    await connected(go, undefined, 2);
    taken.socket.close(1000, TAKEOVER);
    expect(await exited(next.child)).toBe(1);
    await vi.waitFor(() => expect(go.live()).toHaveLength(0), WAIT);
  }, 40_000);

  it('connects a --workspace device to both gateways with its own account ticket', async () => {
    startBoth('--workspace', 'ws-1');
    const [main, second] = [await connected(legacy, 'ws-1'), await connected(go, 'ws-1')];

    expect(main.auth.token).toBe('workspace-token');
    expect(second.query.get('deviceId')).toBe(main.query.get('deviceId'));
    expect(second.query.get('userId')).toBeNull();
    const ticket = requests.find((request) => request.path.endsWith('/tickets/device'));
    expect(ticket?.headers).toMatchObject({ 'oidc-auth': jwt, 'x-workspace-id': 'ws-1' });
  }, 30_000);

  it('accepts --gateway for the device gateway only', async () => {
    startBoth('--gateway', legacy.url);
    await connected(legacy);
    await connected(go);
    expect(count('config.getGlobalConfig')).toBe(0);
    expect(await status()).toMatchObject({ gatewaySource: 'override', gatewayUrl: legacy.url });
  }, 30_000);

  describe('workspace shares', () => {
    it('opens, restores and revokes a share on both gateways', async () => {
      const first = startBoth();
      const deviceId = await enroll();
      const [main, second] = [await connected(legacy, 'ws-1'), await connected(go, 'ws-1')];
      expect(main.auth.token).toBe('share-token');
      expect([main, second].map(({ query }) => query.get('deviceId'))).toEqual([
        deviceId,
        deviceId,
      ]);

      first.child.kill('SIGTERM');
      await exited(first.child);
      await vi.waitFor(() => expect([main.closed, second.closed]).toEqual([true, true]), WAIT);

      devices = [{ deviceId, registered: true }];
      startBoth();
      await connected(legacy, 'ws-1', 2);
      const restored = await connected(go, 'ws-1', 2);
      const revoked = await reply(restored, {
        method: 'unenrollWorkspace',
        params: { workspaceId: 'ws-1' },
        requestId: 'revoke',
        type: 'rpc_request',
      }).catch(() => undefined);
      expect(revoked?.result.success ?? true).toBe(true);
      await vi.waitFor(() => {
        expect(legacy.live('ws-1')).toHaveLength(0);
        expect(go.live('ws-1')).toHaveLength(0);
      }, WAIT);
      // The personal device is not part of the share.
      expect(legacy.live()).toHaveLength(1);
      expect(go.live()).toHaveLength(1);
    }, 60_000);

    it.each(['rejected', 'taken over'])(
      'keeps the Go side of a share whose device gateway side is %s',
      async (reason) => {
        startBoth();
        await enroll();
        const [main, second] = [await connected(legacy, 'ws-1'), await connected(go, 'ws-1')];
        if (reason === 'taken over') main.socket.close(1000, TAKEOVER);
        else {
          legacy.reject = 'revoked';
          main.socket.terminate();
          // One retry with a new token, then it is given up.
          await vi.waitFor(
            () =>
              expect(
                legacy.connections.filter(({ query }) => query.get('workspaceId')),
              ).toHaveLength(3),
            WAIT,
          );
        }
        await vi.waitFor(() => expect(legacy.live('ws-1')).toHaveLength(0), WAIT);
        expect((await reply(second, command('r1', 'printf go'))).result.content).toContain('go');
        expect(go.connections.filter(({ query }) => query.get('workspaceId'))).toHaveLength(1);

        const personal = legacy.live()[0];
        await reply(personal, {
          method: 'unenrollWorkspace',
          params: { workspaceId: 'ws-1' },
          requestId: 'revoke',
          type: 'rpc_request',
        });
        await vi.waitFor(() => expect(go.live('ws-1')).toHaveLength(0), WAIT);
      },
      40_000,
    );
  });
});
