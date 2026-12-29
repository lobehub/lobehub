import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CURRENT_VERSION } from '@lobechat/const';
import { HostService } from '@lobechat/proto/loop/host';
import { createRpcHandler, rpcService } from '@lobechat/proto/server';
import { Hono } from 'hono';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { loopAccessTable } from '@/server/router-hono/internal-rpc/accessTable';
import { createStandaloneServer } from '@/server/router-hono/standaloneServer';
import { requestScope } from '@/server/utils/requestScope';

import { loopHostOptions } from '../host/rpc';
import { hostService } from '../host/service';
import { bodyOf } from './vendor.testHelper';

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** The model gateway of a deployment that pays for a model: it only sends the request on. */
const passOn = async (request: IncomingMessage, response: ServerResponse) => {
  const beta = request.headers['anthropic-beta'];
  const answer = await fetch(String(request.headers['loop-upstream-url']), {
    body: await bodyOf(request),
    headers: {
      'content-type': 'application/json',
      ...(beta && { 'anthropic-beta': String(beta) }),
    },
    method: 'POST',
  });
  response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type')! });
  for await (const part of answer.body!) response.write(part);
  response.end();
};

/** A gateway that says it serves devices, whose calls all go to `deviceUrl`. */
const withDevices = (gatewayUrl: string, deviceUrl: string) => {
  const server = createServer(async (request, response) => {
    if (request.url !== '/internal/v1/route') return void response.writeHead(404).end();
    const { authorization = '' } = request.headers;
    const route = await fetch(gatewayUrl + request.url, { headers: { authorization } }).catch(
      () => undefined,
    );
    if (!route?.ok) return void response.writeHead(route?.status ?? 503).end();
    const devices = { deviceAuthority: 'go', deviceRouteVersion: 1 };
    response.end(JSON.stringify({ ...((await route.json()) as object), ...devices }));
  });
  server.on('upgrade', (request, socket, head) => {
    const { hostname, port } = new URL(
      request.url === '/internal/v1/device' ? deviceUrl : gatewayUrl,
    );
    const peer = connect(Number(port), hostname, () => {
      const headers = [];
      for (let i = 0; i < request.rawHeaders.length; i += 2)
        headers.push(`${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}\r\n`);
      peer.write(`GET ${request.url} HTTP/1.1\r\n${headers.join('')}\r\n`);
      peer.write(head);
      peer.pipe(socket).pipe(peer);
    });
    peer.on('error', () => socket.destroy());
    socket.on('error', () => peer.destroy());
    server.once('close', () => peer.destroy());
  });
  return server;
};

const go = path.resolve(import.meta.dirname, '../../../../../../go');

/**
 * The Go engine and its gateway, built from this checkout and run against this process, whose
 * environment gets the settings of the deployment.
 */
export async function openWorker({
  databaseUrl,
  db,
  deviceUrl,
  env = {},
  redisUrl,
}: {
  databaseUrl: string;
  db: LobeChatDatabase;
  /** The engine makes the calls of devices there. Without it this process makes them. */
  deviceUrl?: string;
  /** More settings of the engine. */
  env?: Record<string, string>;
  redisUrl: string;
}) {
  const place = mkdtempSync(path.join(tmpdir(), 'loop-worker-'));
  for (const command of ['gateway', 'loop-worker'])
    execFileSync(
      'go',
      [
        'build',
        '-buildvcs=false',
        '-ldflags',
        `-X github.com/lobehub/lobehub/go/agent/settings.version=${CURRENT_VERSION}`,
        '-o',
        path.join(place, command),
        `./cmd/${command}`,
      ],
      {
        cwd: go,
        stdio: 'inherit',
      },
    );
  const [enginePort, gatewayPort, applicationPort, hostPort] = [
    await freePort(),
    await freePort(),
    await freePort(),
    await freePort(),
  ];
  const deployment = {
    AGENT_RUNTIME_DEPLOYMENT_ID: `parity-${Date.now()}`,
    AGENT_RUNTIME_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
    AGENT_RUNTIME_SERVICE_TOKEN: 'service-token-of-the-parity-test-worker',
    AGENT_RUNTIME_WORKER_URL: `http://127.0.0.1:${enginePort}`,
  } satisfies LoopDeployment;

  const hostToken = 'host-token-of-the-parity-test-worker';
  // The caller sets its own key when it signs tokens: this process has read it by now.
  process.env.JWKS_KEY ??= JSON.stringify({
    keys: [
      {
        ...generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }),
        alg: 'RS256',
        kid: 'parity',
      },
    ],
  });
  const [{ alg, e, kid, kty, n }] = JSON.parse(process.env.JWKS_KEY).keys;
  // This process is the server that offers the engine.
  Object.assign(process.env, {
    ...deployment,
    INTERNAL_RPC_PORT: String(hostPort),
    INTERNAL_RPC_TOKENS: `agent-runtime=${hostToken}`,
  });
  const answer = createRpcHandler({
    credentials: [{ name: 'agent-runtime', token: hostToken }],
    services: [
      rpcService(HostService, {
        implementation: hostService(db, deployment),
        options: loopHostOptions,
      }),
    ],
    table: loopAccessTable,
  });
  const host = createStandaloneServer(
    new Hono().use('*', requestScope()).post('*', (c) => answer(c.req.raw)),
    { host: '127.0.0.1', keepAliveTimeoutMs: 65_000, port: hostPort },
  );
  await host.listen();
  const application = createServer((request, response) => {
    // The gateway checks its tickets with the key that this server publishes.
    if (request.url === '/oidc/jwks')
      return void response.end(JSON.stringify({ keys: [{ alg, e, kid, kty, n, use: 'sig' }] }));
    if (!request.url!.startsWith('/internal/llm/')) return void response.writeHead(404).end();
    void passOn(request, response).catch(() => response.destroy());
  }).listen(applicationPort, '127.0.0.1');

  const log: string[] = [];
  const children: ChildProcess[] = [];
  let stopped = false;
  const run = (command: string, env: Record<string, string>) => {
    if (stopped) return;
    const child = spawn(path.join(place, command), {
      // Both run on this computer, and so may other tests.
      env: { ...process.env, AGENT_RUNTIME_METRICS_ADDR: '127.0.0.1:0', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text: Buffer) => log.push(text.toString()));
    children.push(child);
    return child;
  };
  const gatewayToken = 'gateway-token-of-the-parity-test-worker';
  run('gateway', {
    AGENT_RUNTIME_REDIS_URL: redisUrl,
    AGENT_RUNTIME_DEPLOYMENT_ID: deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
    AGENT_RUNTIME_GATEWAY_ADDR: `127.0.0.1:${gatewayPort}`,
    AGENT_RUNTIME_GATEWAY_ALLOWED_ORIGINS: 'https://lobehub.test',
    AGENT_RUNTIME_GATEWAY_JWKS_URL: `http://127.0.0.1:${applicationPort}/oidc/jwks`,
    AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN: gatewayToken,
    AGENT_RUNTIME_HOST_URL: `http://127.0.0.1:${applicationPort}`,
  });
  const devices = deviceUrl && withDevices(deployment.AGENT_RUNTIME_GATEWAY_URL, deviceUrl);
  if (devices) await new Promise<void>((resolve) => devices.listen(0, '127.0.0.1', resolve));
  const gatewayUrl = devices
    ? `http://127.0.0.1:${(devices.address() as AddressInfo).port}`
    : deployment.AGENT_RUNTIME_GATEWAY_URL;
  const startEngine = () =>
    run('loop-worker', {
      KEY_VAULTS_SECRET: process.env.KEY_VAULTS_SECRET!,
      AGENT_RUNTIME_REDIS_URL: redisUrl,
      DATABASE_URL: databaseUrl,
      AGENT_RUNTIME_DEPLOYMENT_ID: deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
      AGENT_RUNTIME_GATEWAY_INTERNAL_URL: gatewayUrl,
      AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN: gatewayToken,
      AGENT_RUNTIME_HOST_RPC_TOKEN: hostToken,
      AGENT_RUNTIME_HOST_RPC_URL: `http://127.0.0.1:${hostPort}`,
      AGENT_RUNTIME_HOST_URL: `http://127.0.0.1:${applicationPort}`,
      AGENT_RUNTIME_RELEASE: 'parity',
      AGENT_RUNTIME_SERVICE_TOKEN: deployment.AGENT_RUNTIME_SERVICE_TOKEN,
      AGENT_RUNTIME_WORKER_ADDR: `127.0.0.1:${enginePort}`,
      ...env,
    });
  let engine = startEngine();
  return {
    close: () => {
      stopped = true;
      for (const child of children) child.kill('SIGKILL');
      for (const server of [application, host.server, ...(devices ? [devices] : [])]) {
        server.closeAllConnections();
        server.close();
      }
      rmSync(place, { force: true, recursive: true });
    },
    deployment,
    /** Breaks every call the engine has here, as the end of this server does. */
    loseHost: () => host.server.closeAllConnections(),
    /** Ends the engine without a warning and starts another one. */
    replaceEngine: async () => {
      const gone = new Promise((resolve) => engine!.once('exit', resolve));
      engine!.kill('SIGKILL');
      await gone;
      engine = startEngine();
    },
    /** What the processes have written so far. */
    log,
  };
}
