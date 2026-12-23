// @vitest-environment node
import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { connectNodeAdapter, createConnectTransport } from '@connectrpc/connect-node';
import { drizzle } from 'drizzle-orm/node-postgres';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  type ExecuteToolEvent,
  type ExecuteToolRequest,
  HostService,
} from '@/server/modules/AgentLoop/proto/host_pb';
import {
  type SignalRequest,
  SignalResponseSchema,
  SignalStatus,
} from '@/server/modules/AgentLoop/proto/signal_pb';
import { TurnService } from '@/server/modules/AgentLoop/proto/turn_pb';
import { buildPluginMcpParams } from '@/server/services/mcp/pluginParams';

import { deployment as base, ids, parse, request, seed } from './host.testHelper';
import { toolRunFacts } from './runtime';

/**
 * Real server processes that are stopped and killed. The database is named in
 * `HOST_FAULTS_DATABASE_URL` and dropped afterwards, so it must not exist yet.
 *
 *   HOST_FAULTS_DATABASE_URL=postgres://postgres@127.0.0.1:5432/host_faults \
 *   HOST_FAULTS_REDIS_URL=redis://127.0.0.1:6379/10 vitest run …/faults.process.test.ts
 */
const databaseUrl = process.env.HOST_FAULTS_DATABASE_URL;
const redisUrl = process.env.HOST_FAULTS_REDIS_URL;

describe.skipIf(!databaseUrl || !redisUrl)('tools when processes stop', { timeout: 60_000 }, () => {
  const fixture = fileURLToPath(new URL('fixtures/replica.mts', import.meta.url));
  const root = fileURLToPath(new URL('../../../../../../', import.meta.url));
  const name = databaseUrl ? new URL(databaseUrl).pathname.slice(1) : '';
  const deploymentId = `faults-${Date.now()}`;
  const replicas = new Set<ChildProcess>();
  let db: LobeChatDatabase;
  let pool: Pool;
  let redis: Redis;
  let folder: string;
  let worker: Server | undefined;
  let workerPort = 0;
  let signals: SignalRequest[] = [];

  const admin = async (statement: string) => {
    const url = new URL(databaseUrl!);
    url.pathname = '/postgres';
    const client = new Pool({ connectionString: url.toString(), max: 1 });
    await client.query(statement).finally(() => client.end());
  };

  beforeAll(async () => {
    redis = new Redis(redisUrl!);
    await admin(`CREATE DATABASE "${name}"`);
    pool = new Pool({ connectionString: databaseUrl });
    const { generateDrizzleJson, generateMigration } = await import('drizzle-kit/api');
    const statements = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson(schema as never),
    );
    // Some foreign keys refer to a unique index, which has to come first.
    const late = (statement: string) => Number(statement.includes('FOREIGN KEY'));
    for (const statement of statements.sort((a, b) => late(a) - late(b))) {
      // A plain PostgreSQL has neither vectors nor full text search.
      const plain = statement.replaceAll(/\b(?:half)?vec(?:tor)?\(\d+\)/g, 'text');
      await pool.query(plain).catch((error) => {
        if (!/INDEX/.test(statement)) throw error;
      });
    }
    db = drizzle(pool, { schema }) as unknown as LobeChatDatabase;
  }, 60_000);
  afterAll(async () => {
    const keys = await redis.keys(`loop:host:${deploymentId}:*`);
    if (keys.length) await redis.del(...keys);
    redis.disconnect();
    await pool.end();
    await admin(`DROP DATABASE "${name}" WITH (FORCE)`);
  });

  /** The Go worker as far as the host sees it. */
  const startWorker = async () => {
    worker = createServer(
      connectNodeAdapter({
        routes: (router) =>
          router.service(TurnService, {
            signal: (message) => {
              signals.push(message);
              return create(SignalResponseSchema, { status: SignalStatus.ACCEPTED });
            },
          }),
      }),
    );
    worker.listen(workerPort, '127.0.0.1');
    await once(worker, 'listening');
    workerPort = (worker.address() as AddressInfo).port;
  };
  const killWorker = async () => {
    const closed = once(worker!, 'close');
    worker!.close();
    worker!.closeAllConnections();
    await closed;
  };

  beforeEach(async () => {
    folder = mkdtempSync(path.join(tmpdir(), 'host-faults-'));
    signals = [];
    await startWorker();
    await seed(db);
    const keys = await redis.keys(`loop:host:${deploymentId}:*`);
    if (keys.length) await redis.del(...keys);
  });
  afterEach(async () => {
    for (const child of replicas) child.kill('SIGKILL');
    replicas.clear();
    if (worker?.listening) await killWorker();
    rmSync(folder, { force: true, recursive: true });
  });

  const effects = () => {
    const file = path.join(folder, 'effects');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
  };
  const release = () => writeFileSync(path.join(folder, 'release'), '');

  async function startReplica() {
    const env = {
      ...process.env,
      ...base,
      DATABASE_DRIVER: 'node',
      DATABASE_URL: databaseUrl,
      EFFECTS: path.join(folder, 'effects'),
      LOOP_DEPLOYMENT_ID: deploymentId,
      LOOP_ENABLED_AGENTS: '',
      LOOP_ENABLED_USERS: '',
      LOOP_GATEWAY_JWT_SECRET: 'gateway-secret-gateway-secret-gateway',
      LOOP_GATEWAY_URL: 'http://127.0.0.1:9',
      LOOP_WORKER_URL: `http://127.0.0.1:${workerPort}`,
      NODE_ENV: 'production',
      REDIS_URL: redisUrl,
      RELEASE: path.join(folder, 'release'),
    } as unknown as NodeJS.ProcessEnv;
    delete env.VITEST;
    const child = fork(
      path.join(root, 'node_modules/vite-node/dist/cli.mjs'),
      ['--config', 'apps/server/viteNodeServer.config.ts', fixture],
      { cwd: root, env, silent: true },
    );
    replicas.add(child);
    let output = '';
    child.stdout!.on('data', (chunk) => (output += chunk));
    child.stderr!.on('data', (chunk) => (output += chunk));
    const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
    const [{ port }] = (await Promise.race([
      once(child, 'message'),
      exited.then(([code]) => {
        throw new Error(`The replica exited with ${code}\n${output}`);
      }),
    ])) as [{ port: number }];
    const client = createClient(
      HostService,
      createConnectTransport({
        baseUrl: `http://127.0.0.1:${port}`,
        httpVersion: '1.1',
        interceptors: [
          (next) => (message) => {
            message.header.set('Authorization', `Bearer ${base.LOOP_SERVICE_TOKEN}`);
            return next(message);
          },
        ],
      }),
    );
    return { child, client, exited, output: () => output };
  }
  type Replica = Awaited<ReturnType<typeof startReplica>>;

  /** Go's side of one call: the reply, or the code it ended with. */
  function send({ client }: Replica, message: ExecuteToolRequest) {
    const connection = new AbortController();
    const accepted = Promise.withResolvers<void>();
    const reply = (async () => {
      let last: ExecuteToolEvent['kind'] | undefined;
      for await (const { kind } of client.executeTool(message, { signal: connection.signal })) {
        last = kind;
        if (kind.case === 'accepted') accepted.resolve();
      }
      return last?.case === 'result' || last?.case === 'deferred' ? last.value : undefined;
    })().catch((error) => ConnectError.from(error).code);
    return { accepted: accepted.promise, drop: () => connection.abort(), reply };
  }
  const sealed = (values?: Parameters<typeof request>[1]) =>
    request(toolRunFacts({}), { deadlineMs: BigInt(Date.now() + 30_000), ...values }, deploymentId);
  const begun = () => vi.waitFor(() => expect(effects()).toContain('started'), { timeout: 10_000 });
  const exitOf = (replica: Replica) =>
    Promise.race([
      replica.exited.then(([code]) => code),
      new Promise((resolve) => setTimeout(resolve, 300, 'running')),
    ]);

  it('N105: a stopping server finishes its tool, answers, and takes no new one', async () => {
    const replica = await startReplica();
    const call = send(replica, await sealed());
    await begun();
    replica.child.kill('SIGTERM');
    await vi.waitFor(() => expect(replica.output()).toContain('stopped accepting new connections'));

    // Go sends it to another replica instead.
    const refused = send(replica, await sealed({ dispatchId: 'another' }));
    expect(await refused.reply).toBe(Code.Unavailable);
    expect(await exitOf(replica)).toBe('running');

    release();
    expect(await call.reply).toMatchObject({ content: 'done', success: true });
    expect(await replica.exited).toEqual([0, null]);
    expect(effects()).toEqual(['started', 'finished']);
    expect(signals).toEqual([]);
  });

  it('N105: a killed worker neither cancels the tool nor ends the server', async () => {
    const replica = await startReplica();
    const call = send(replica, await sealed());
    await begun();
    call.drop();
    await killWorker();
    replica.child.kill('SIGTERM');
    await vi.waitFor(() => expect(replica.output()).toContain('stopped accepting new connections'));
    release();
    await vi.waitFor(() => expect(effects()).toContain('finished'));
    // It has the result and nobody to give it to.
    await vi.waitFor(() => expect(replica.output()).toContain('Cannot hand a tool result back'));
    expect(await exitOf(replica)).toBe('running');

    await startWorker();
    expect(await replica.exited).toEqual([0, null]);
    expect(signals.map(({ kind, turnId }) => [turnId, kind.case])).toEqual([
      [ids.turn, 'toolResult'],
    ]);
    expect(signals[0].kind.value).toMatchObject({ content: 'done', dispatchId: 'dispatch' });
    expect(effects()).toEqual(['started', 'finished']);
  });

  it('N105: the worker that takes over gets the result of the same run', async () => {
    const [first, second] = await Promise.all([startReplica(), startReplica()]);
    const message = await sealed();
    const lost = send(first, message);
    await begun();
    lost.drop();
    const again = send(second, message);
    await again.accepted;
    release();
    expect(await again.reply).toMatchObject({ content: 'done', success: true });
    expect(effects()).toEqual(['started', 'finished']);
  });

  it('N106: a killed server leaves the outcome unknown until Go asks for another try', async () => {
    const [first, second] = await Promise.all([startReplica(), startReplica()]);
    const message = await sealed({ deadlineMs: BigInt(Date.now() + 2000) });
    const call = send(first, message);
    await begun();
    first.child.kill('SIGKILL');
    expect(await call.reply).toBe(Code.Unavailable);

    // A tool that writes: the same request never runs it again.
    release();
    expect(await send(second, message).reply).toBe(Code.DeadlineExceeded);
    expect(effects()).toEqual(['started']);

    // One that only reads: Go sends the next attempt.
    const next = await sealed({ step: { attempt: 2 } });
    expect(await send(second, next).reply).toMatchObject({ content: 'done' });
    expect(effects()).toEqual(['started', 'started', 'finished']);
  });

  it('N109: any later server goes on from the question Go stored', async () => {
    const manifest = {
      api: [{ description: '', name: 'noop', parameters: {} }],
      identifier: 'remote',
    };
    const customParams = { mcp: { type: 'http', url: 'https://mcp.example.com' } } as never;
    await db.insert(schema.userInstalledPlugins).values({
      customParams,
      identifier: 'remote',
      manifest: { ...manifest, meta: {}, type: 'mcp' },
      type: 'customPlugin',
      userId: ids.user,
    } as never);
    const facts = toolRunFacts({
      operationToolSet: {
        enabledToolIds: ['remote'],
        manifestMap: {
          remote: {
            ...manifest,
            mcpParams: buildPluginMcpParams({ customParams, identifier: 'remote' }),
            meta: {},
            type: 'mcp',
          },
        },
        sourceMap: { remote: 'mcp' },
        tools: [],
      } as never,
    });
    const message = (values: Parameters<typeof request>[1] = {}) =>
      request(
        facts,
        {
          apiName: 'noop',
          argumentsJson: '{}',
          deadlineMs: BigInt(Date.now() + 30_000),
          identifier: 'remote',
          manifestJson: JSON.stringify({ ...manifest, meta: {}, type: 'mcp' }),
          source: 'mcp',
          ...values,
        },
        deploymentId,
      );
    const first = await startReplica();
    const question = await send(first, await message()).reply;
    expect(question).toMatchObject({ reason: 'input' });
    const { continuation, requestJson } = question as {
      continuation: Uint8Array;
      requestJson: string;
    };
    expect(parse(requestJson).request.requests.name.message).toBe('Who?');
    // Nothing waits for the user here, so the server can go at once.
    first.child.kill('SIGTERM');
    expect(await first.exited).toEqual([0, null]);

    const second = await startReplica();
    const answerJson = JSON.stringify({ name: { action: 'accept', content: { name: 'Ann' } } });
    const reply = await send(second, await message({ answerJson, continuation })).reply;
    expect(reply).toMatchObject({ content: 'hello Ann', success: true });
    expect(effects()).toEqual(['asked', 'continued']);
  });
});
