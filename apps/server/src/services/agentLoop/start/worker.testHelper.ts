import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { HostService } from '@lobechat/proto/loop/host';
import { createRpcHandler, rpcService } from '@lobechat/proto/server';
import { Hono } from 'hono';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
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

const go = path.resolve(import.meta.dirname, '../../../../../../go');

/**
 * The Go engine and its gateway, built from this checkout and run against this process, whose
 * environment gets the settings of the deployment.
 */
export async function openWorker({
  databaseUrl,
  db,
  deviceUrl,
  redisUrl,
}: {
  databaseUrl: string;
  db: LobeChatDatabase;
  /** The engine makes the calls of devices there. Without it this process makes them. */
  deviceUrl?: string;
  redisUrl: string;
}) {
  const place = mkdtempSync(path.join(tmpdir(), 'loop-worker-'));
  for (const command of ['gateway', 'loop-worker'])
    execFileSync(
      'go',
      ['build', '-buildvcs=false', '-o', path.join(place, command), `./cmd/${command}`],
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
    LOOP_DEPLOYMENT_ID: `parity-${Date.now()}`,
    LOOP_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
    LOOP_SERVICE_TOKEN: 'service-token-of-the-parity-test-worker',
    LOOP_WORKER_URL: `http://127.0.0.1:${enginePort}`,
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
    INTERNAL_RPC_TOKENS: `loop=${hostToken}`,
  });
  const answer = createRpcHandler({
    credentials: [{ name: 'loop', token: hostToken }],
    services: [
      rpcService(HostService, {
        callers: ['loop'],
        implementation: hostService(db, deployment),
        options: loopHostOptions,
      }),
    ],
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
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text: Buffer) => log.push(text.toString()));
    children.push(child);
    return child;
  };
  const gatewayToken = 'gateway-token-of-the-parity-test-worker';
  run('gateway', {
    LOOP_CHECKPOINT_REDIS_URL: redisUrl,
    LOOP_DEPLOYMENT_ID: deployment.LOOP_DEPLOYMENT_ID,
    LOOP_GATEWAY_ADDR: `127.0.0.1:${gatewayPort}`,
    LOOP_GATEWAY_ALLOWED_ORIGINS: 'https://lobehub.test',
    LOOP_GATEWAY_JWKS_URL: `http://127.0.0.1:${applicationPort}/oidc/jwks`,
    LOOP_GATEWAY_SERVICE_TOKEN: gatewayToken,
    LOOP_HOST_URL: `http://127.0.0.1:${applicationPort}`,
  });
  const startEngine = () =>
    run('loop-worker', {
      KEY_VAULTS_SECRET: process.env.KEY_VAULTS_SECRET!,
      LOOP_CHECKPOINT_REDIS_URL: redisUrl,
      LOOP_DATABASE_URL: databaseUrl,
      LOOP_DEPLOYMENT_ID: deployment.LOOP_DEPLOYMENT_ID,
      LOOP_DEVICE_GATEWAY_INTERNAL_URL: deviceUrl ?? '',
      LOOP_GATEWAY_INTERNAL_URL: deployment.LOOP_GATEWAY_URL,
      LOOP_GATEWAY_SERVICE_TOKEN: gatewayToken,
      LOOP_HOST_RPC_TOKEN: hostToken,
      LOOP_HOST_RPC_URL: `http://127.0.0.1:${hostPort}`,
      LOOP_HOST_URL: `http://127.0.0.1:${applicationPort}`,
      LOOP_LOBEHUB_VERSION: process.env.npm_package_version ?? '0.0.0',
      LOOP_RELEASE: 'parity',
      LOOP_SERVICE_TOKEN: deployment.LOOP_SERVICE_TOKEN,
      LOOP_WORKER_ADDR: `127.0.0.1:${enginePort}`,
    });
  let engine = startEngine();
  return {
    close: () => {
      stopped = true;
      for (const child of children) child.kill('SIGKILL');
      for (const server of [application, host.server]) {
        server.closeAllConnections();
        server.close();
      }
      rmSync(place, { force: true, recursive: true });
    },
    deployment,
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
