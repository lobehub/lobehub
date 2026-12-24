import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { connectNodeAdapter } from '@connectrpc/connect-node';
import { HostService } from '@lobechat/proto/loop/host';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { hostMessageBytes, hostService } from '../host/service';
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
  const answer = await fetch(String(request.headers['loop-upstream-url']), {
    body: await bodyOf(request),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type')! });
  for await (const part of answer.body!) response.write(part);
  response.end();
};

const go = path.resolve(import.meta.dirname, '../../../../../../go');

/** The Go engine and its gateway, built from this checkout and run against this process. */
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
  const [enginePort, gatewayPort, hostPort] = [
    await freePort(),
    await freePort(),
    await freePort(),
  ];
  const deployment = {
    LOOP_DEPLOYMENT_ID: `parity-${Date.now()}`,
    LOOP_ENABLED_AGENTS: [],
    LOOP_ENABLED_USERS: [],
    LOOP_GATEWAY_JWT_SECRET: 'gateway-ticket-secret-of-the-parity-test',
    LOOP_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
    LOOP_SERVICE_TOKEN: 'service-token-of-the-parity-test-worker',
    LOOP_WORKER_URL: `http://127.0.0.1:${enginePort}`,
  } satisfies LoopDeployment;

  const adapter = connectNodeAdapter({
    readMaxBytes: hostMessageBytes,
    routes: (router) => void router.service(HostService, hostService(db, deployment)),
    writeMaxBytes: hostMessageBytes,
  });
  const host = createServer((request, response) =>
    request.url!.startsWith('/internal/llm/')
      ? void passOn(request, response).catch(() => response.destroy())
      : adapter(request, response),
  ).listen(hostPort, '127.0.0.1');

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
    LOOP_GATEWAY_JWT_SECRET: deployment.LOOP_GATEWAY_JWT_SECRET,
    LOOP_GATEWAY_SERVICE_TOKEN: gatewayToken,
    LOOP_HOST_URL: `http://127.0.0.1:${hostPort}`,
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
      LOOP_HOST_URL: `http://127.0.0.1:${hostPort}`,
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
      host.closeAllConnections();
      host.close();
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
