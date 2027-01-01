import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { CURRENT_VERSION } from '@lobechat/const';
import { HostService } from '@lobechat/proto/agent-runtime/host';
import { createCertificateRpcHandler, createRpcHandler, rpcService } from '@lobechat/proto/server';
import { createTestCa, createTlsDir, writeTls } from '@lobechat/proto/tls.testHelper';
import { Hono } from 'hono';

import type { LobeChatDatabase } from '@/database/type';
import { internalTls } from '@/libs/internalTls';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { agentRuntimeAccessTable } from '@/server/router-hono/internal-rpc/accessTable';
import { type CallerBindings, createStandaloneServer } from '@/server/router-hono/standaloneServer';
import { requestScope } from '@/server/utils/requestScope';

import { agentRuntimeHostOptions } from '../host/rpc';
import { hostService } from '../host/service';

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** What the error hooks of a deployment tell the reader of an error. */
export const SHOWN = { traceId: 'log-1' };

/** The answer of a vendor, and after it what the engine asks a model gateway to say at the end. */
async function* toldToTheEnd(answer: Response) {
  try {
    if (answer.body) yield* answer.body;
  } catch {
    const mark = (name: string) => `\0agent-runtime-gateway:${name}\0`;
    const said = mark('error-body') + JSON.stringify(SHOWN) + mark('interrupted');
    yield new TextEncoder().encode(said);
  }
}

/** The model gateway of a deployment that pays for a model: it only sends the request on. */
const passOn = async (request: Request) => {
  const beta = request.headers.get('anthropic-beta');
  const answer = await fetch(request.headers.get('agent-runtime-upstream-url')!, {
    body: await request.text(),
    headers: { 'content-type': 'application/json', ...(beta && { 'anthropic-beta': beta }) },
    method: 'POST',
  });
  return new Response(Readable.toWeb(Readable.from(toldToTheEnd(answer))) as ReadableStream, {
    headers: {
      'agent-runtime-channel-id': request.headers.get('agent-runtime-channel-id') ?? '',
      'agent-runtime-error-body': 'marked',
      'agent-runtime-interruption': 'marked',
      'content-type': answer.headers.get('content-type')!,
    },
    status: answer.status,
  });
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
 * environment gets the settings of the deployment. When `INTERNAL_TLS_DIR` names an empty folder, it gets
 * the certificate of this process, and all three know each other by certificates and have no token.
 */
export async function openWorker({
  databaseUrl,
  db,
  deviceUrl,
  env = {},
  hosts = 1,
  redisUrl,
}: {
  databaseUrl: string;
  db: LobeChatDatabase;
  /** The engine makes the calls of devices there. Without it this process makes them. */
  deviceUrl?: string;
  /** More settings of the engine. */
  env?: Record<string, string>;
  /** Servers behind one address, which take the calls of the engine in turn. */
  hosts?: number;
  redisUrl: string;
}) {
  const place = mkdtempSync(path.join(tmpdir(), 'agent-runtime-worker-'));
  for (const command of ['agent-runtime-gateway', 'agent-runtime-worker'])
    execFileSync(
      'go',
      [
        'build',
        '-buildvcs=false',
        '-ldflags',
        `-X github.com/lobehub/lobehub/go/internal/settings.version=${CURRENT_VERSION}`,
        '-o',
        path.join(place, command),
        `./cmd/${command}`,
      ],
      {
        cwd: go,
        stdio: 'inherit',
      },
    );
  const [enginePort, gatewayPort, applicationPort, hostPort, gatewayTlsPort] = [
    await freePort(),
    await freePort(),
    await freePort(),
    await freePort(),
    await freePort(),
  ];
  const ownTlsDir = process.env.INTERNAL_TLS_DIR;
  const ca = ownTlsDir ? await createTestCa() : undefined;
  if (ca && deviceUrl) throw new Error('The stand-in for devices has no certificate');
  // Somebody's own certificate stays as it is.
  if (ca && readdirSync(ownTlsDir!).length > 0) throw new Error('INTERNAL_TLS_DIR is not empty');
  if (ca) writeTls(ownTlsDir!, await ca.production('lobehub'), ca);
  const tlsDirs: string[] = [];
  /** The certificate of one of the programs, and the port for those that show theirs. */
  const certificate = async (service: string, port: number) => {
    const INTERNAL_TLS_DIR = createTlsDir(await ca!.production(service), ca!);
    tlsDirs.push(INTERNAL_TLS_DIR);
    return { INTERNAL_TLS_DIR, INTERNAL_TLS_PORT: String(port) };
  };
  const internalUrl = (port: number) =>
    ca ? `https://localhost:${port}` : `http://127.0.0.1:${port}`;

  const serviceToken = 'service-token-of-the-parity-test-worker';
  const deployment: GoAgentRuntimeDeployment = {
    AGENT_RUNTIME_DEPLOYMENT_ID: `parity-${Date.now()}`,
    AGENT_RUNTIME_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
    AGENT_RUNTIME_WORKER_URL: internalUrl(enginePort),
    ...(!ca && { AGENT_RUNTIME_SERVICE_TOKEN: serviceToken }),
  };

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
    ...(!ca && {
      INTERNAL_RPC_PORT: String(hostPort),
      INTERNAL_RPC_TOKENS: `agent-runtime=${hostToken}`,
    }),
  });
  const inTurn = <T>(answers: T[]) => {
    let next = 0;
    return () => answers[next++ % answers.length];
  };
  const offered = Array.from({ length: hosts }, () => ({
    routes: [{ handle: passOn, method: 'POST /internal/llm/{protocol}' as const }],
    services: [
      rpcService(HostService, {
        implementation: hostService(db, deployment),
        options: agentRuntimeHostOptions,
      }),
    ],
    table: agentRuntimeAccessTable,
  }));
  const calls = new Hono<{ Bindings: CallerBindings }>().use('*', requestScope());
  if (ca) {
    const answer = inTurn(offered.map(createCertificateRpcHandler));
    calls.post('*', (c) => answer()(c.req.raw, c.env.caller));
  } else {
    const credentials = [{ name: 'agent-runtime' as const, token: hostToken }];
    const answer = inTurn(offered.map((own) => createRpcHandler({ ...own, credentials })));
    calls.post('*', (c) => answer()(c.req.raw));
  }
  const own = { host: '127.0.0.1', keepAliveTimeoutMs: 65_000 };
  const host = createStandaloneServer(calls as unknown as Hono, {
    ...own,
    port: hostPort,
    tls: internalTls(),
  });
  await host.listen();
  // The gateway checks its tickets with the key that this server publishes.
  const publicPaths = new Hono().get('/oidc/jwks', (c) =>
    c.json({ keys: [{ alg, e, kid, kty, n, use: 'sig' }] }),
  );
  if (!ca) publicPaths.post('/internal/llm/:protocol', (c) => passOn(c.req.raw));
  const application = createStandaloneServer(publicPaths, { ...own, port: applicationPort });
  await application.listen();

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
  run('agent-runtime-gateway', {
    AGENT_RUNTIME_REDIS_URL: redisUrl,
    AGENT_RUNTIME_DEPLOYMENT_ID: deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
    AGENT_RUNTIME_GATEWAY_ADDR: `127.0.0.1:${gatewayPort}`,
    AGENT_RUNTIME_GATEWAY_ALLOWED_ORIGINS: 'https://lobehub.test',
    AGENT_RUNTIME_GATEWAY_JWKS_URL: `http://127.0.0.1:${applicationPort}/oidc/jwks`,
    ...(ca
      ? await certificate('agent-runtime-gateway', gatewayTlsPort)
      : {
          AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN: gatewayToken,
          AGENT_RUNTIME_HOST_URL: `http://127.0.0.1:${applicationPort}`,
        }),
  });
  const devices = deviceUrl && withDevices(deployment.AGENT_RUNTIME_GATEWAY_URL, deviceUrl);
  if (devices) await new Promise<void>((resolve) => devices.listen(0, '127.0.0.1', resolve));
  const gatewayUrl = devices
    ? `http://127.0.0.1:${(devices.address() as AddressInfo).port}`
    : internalUrl(ca ? gatewayTlsPort : gatewayPort);
  const engineSecrets: Record<string, string> = ca
    ? await certificate('agent-runtime', enginePort)
    : {
        AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN: gatewayToken,
        AGENT_RUNTIME_HOST_RPC_TOKEN: hostToken,
        AGENT_RUNTIME_HOST_URL: `http://127.0.0.1:${applicationPort}`,
        AGENT_RUNTIME_SERVICE_TOKEN: serviceToken,
        AGENT_RUNTIME_WORKER_ADDR: `127.0.0.1:${enginePort}`,
      };
  const startEngine = () =>
    run('agent-runtime-worker', {
      KEY_VAULTS_SECRET: process.env.KEY_VAULTS_SECRET!,
      AGENT_RUNTIME_REDIS_URL: redisUrl,
      DATABASE_URL: databaseUrl,
      AGENT_RUNTIME_DEPLOYMENT_ID: deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
      AGENT_RUNTIME_GATEWAY_INTERNAL_URL: gatewayUrl,
      AGENT_RUNTIME_HOST_RPC_URL: internalUrl(hostPort),
      AGENT_RUNTIME_RELEASE: 'parity',
      ...engineSecrets,
      ...env,
    });
  let engine = startEngine();
  return {
    close: () => {
      stopped = true;
      for (const child of children) child.kill('SIGKILL');
      for (const server of [application.server, host.server, ...(devices ? [devices] : [])]) {
        server.closeAllConnections();
        server.close();
      }
      for (const dir of [place, ...tlsDirs]) rmSync(dir, { force: true, recursive: true });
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
