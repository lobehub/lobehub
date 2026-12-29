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
import {
  type ExecuteToolEvent,
  type ExecuteToolRequest,
  HostService,
  type TurnEvent,
  TurnEventSchema,
} from '@lobechat/proto/agent-runtime/host';
import {
  type SignalRequest,
  SignalResponseSchema,
  SignalStatus,
} from '@lobechat/proto/agent-runtime/signal';
import {
  GetViewResponseSchema,
  type StartRequest,
  StartResponseSchema,
  TurnService,
} from '@lobechat/proto/agent-runtime/turn';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { buildPluginMcpParams } from '@/server/services/mcp/pluginParams';
import { redisService } from '@/server/services/redis';

import { deployment as base, ids, parse, request, scope, seed } from './host.testHelper';
import { toolRunFacts } from './runtime';

vi.hoisted(() => {
  // The queue the test fills is the one the servers read.
  if (process.env.HOST_FAULTS_REDIS_URL) process.env.REDIS_URL = process.env.HOST_FAULTS_REDIS_URL;
});

/**
 * Real server processes that are stopped and killed. The database is named in
 * `HOST_FAULTS_DATABASE_URL` and dropped afterwards, so it must not exist yet.
 *
 *   HOST_FAULTS_DATABASE_URL=postgres://postgres@127.0.0.1:5432/host_faults \
 *   HOST_FAULTS_REDIS_URL=redis://127.0.0.1:6379/10 vitest run …/faults.process.test.ts
 */
const databaseUrl = process.env.HOST_FAULTS_DATABASE_URL;
const redisUrl = process.env.HOST_FAULTS_REDIS_URL;
const hostToken = 'host-token-host-token-host-token-host';

/** Includes the start of the processes, which takes long on a busy machine. */
const timeout = 240_000;

describe.skipIf(!databaseUrl || !redisUrl)('tools when processes stop', { timeout }, () => {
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
  let starts: StartRequest[] = [];
  /** Holds back what the worker says to a start. */
  let answerStart: Promise<unknown> | undefined;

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
    const keys = await redis.keys(`agent:*:${deploymentId}:*`);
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
            getView: () => create(GetViewResponseSchema, { found: false }),
            start: async (message) => {
              starts.push(message);
              await answerStart;
              return create(StartResponseSchema, {});
            },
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
    starts = [];
    answerStart = undefined;
    await startWorker();
    await seed(db);
    const keys = [
      ...(await redis.keys(`agent:*:${deploymentId}:*`)),
      // A test that was cut short leaves what it queued.
      ...(await redis.keys(`*:follow_ups*:${ids.user}:${ids.topic}:*`)),
    ];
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
      INTERNAL_RPC_PORT: '3313',
      INTERNAL_RPC_TOKENS: `agent-runtime=${hostToken}`,
      JWKS_KEY: 'configured',
      AGENT_RUNTIME_DEPLOYMENT_ID: deploymentId,
      AGENT_RUNTIME_GATEWAY_URL: 'http://127.0.0.1:9',
      AGENT_RUNTIME_WORKER_URL: `http://127.0.0.1:${workerPort}`,
      NODE_ENV: 'production',
      REDIS_URL: redisUrl,
      RELEASE: path.join(folder, 'release'),
      S3_ACCESS_KEY_ID: 'faults',
      S3_BUCKET: 'faults',
      S3_ENDPOINT: 'http://127.0.0.1:9',
      S3_SECRET_ACCESS_KEY: 'faults',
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
    const [{ applicationPort, port }] = (await Promise.race([
      once(child, 'message'),
      exited.then(([code]) => {
        throw new Error(`The replica exited with ${code}\n${output}`);
      }),
    ])) as [{ applicationPort: number; port: number }];
    const client = createClient(
      HostService,
      createConnectTransport({
        baseUrl: `http://127.0.0.1:${port}`,
        httpVersion: '1.1',
        interceptors: [
          (next) => (message) => {
            message.header.set('Authorization', `Bearer ${hostToken}`);
            return next(message);
          },
        ],
      }),
    );
    return { applicationPort, child, client, exited, output: () => output };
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

  /** The conversation is one of the new engine, and its model can be called. */
  const useGo = async () => {
    await db
      .update(schema.agents)
      .set({ model: 'gpt-4o', provider: 'openai' })
      .where(eq(schema.agents.id, ids.agent));
    await db
      .update(schema.topics)
      .set({ metadata: { harness: 'go-v1' } })
      .where(eq(schema.topics.id, ids.topic));
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    await db.insert(schema.aiProviders).values({
      enabled: true,
      id: 'openai',
      keyVaults: await vault.encrypt(JSON.stringify({ apiKey: 'sk-test' })),
      settings: {},
      source: 'builtin',
      userId: ids.user,
    });
  };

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

  it('N105: a server that stops with its last request takes no new tool meanwhile', async () => {
    const replica = await startReplica();
    const stream = await fetch(`http://127.0.0.1:${replica.applicationPort}/stream`);
    const call = send(replica, await sealed());
    await begun();
    replica.child.kill('SIGTERM');
    await vi.waitFor(() => expect(replica.output()).toContain('stopped accepting new connections'));

    // The port still answers, for services that the open request may need.
    const refused = send(replica, await sealed({ dispatchId: 'another' }));
    expect(await refused.reply).toBe(Code.Unavailable);

    // The tool outlasts the application, and its result still arrives.
    replica.child.send('finish');
    expect(await stream.text()).toBe('open');
    expect(await exitOf(replica)).toBe('running');
    release();
    expect(await call.reply).toMatchObject({ content: 'done', success: true });
    expect(await replica.exited).toEqual([0, null]);
    expect(effects()).toEqual(['started', 'finished']);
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

  it('N106: another server says that a killed one is gone, and Go asks for another try', async () => {
    const [first, second] = await Promise.all([startReplica(), startReplica()]);
    const message = await sealed({ deadlineMs: BigInt(Date.now() + 10 * 60_000) });
    const call = send(first, message);
    await begun();
    const killedAt = Date.now();
    first.child.kill('SIGKILL');
    expect(await call.reply).toBe(Code.Unavailable);

    // A tool that writes: the same request never runs it again.
    release();
    expect(await send(second, message).reply).toBe(Code.Aborted);
    expect(Date.now() - killedAt).toBeLessThan(75_000);
    expect(effects()).toEqual(['started']);

    // One that only reads: Go sends the next attempt.
    const next = await sealed({ step: { attempt: 2 } });
    expect(await send(second, next).reply).toMatchObject({ content: 'done' });
    expect(effects()).toEqual(['started', 'started', 'finished']);
  });

  for (const moment of ['before the sub-agent is stored', 'while the worker is told'] as const)
    it(`starts one sub-agent when the server is killed ${moment}`, async () => {
      await useGo();
      await db
        .update(schema.agentOperations)
        .set({ appContext: { sourceMessageId: ids.assistant } })
        .where(eq(schema.agentOperations.id, ids.turn));
      const [first, second] = await Promise.all([startReplica(), startReplica()]);
      const start = (attempt: number) =>
        sealed({
          apiName: 'callSubAgent',
          argumentsJson: JSON.stringify({ description: 'Look', instruction: 'Look it up' }),
          deadlineMs: BigInt(Date.now() + 10 * 60_000),
          identifier: 'lobe-agent',
          source: 'builtin',
          step: { attempt },
        });
      const children = () =>
        db
          .select({ id: schema.agentOperations.id, status: schema.agentOperations.status })
          .from(schema.agentOperations)
          .where(eq(schema.agentOperations.parentOperationId, ids.turn));

      const isStored = moment === 'while the worker is told';
      let reply: unknown;
      const writer = await pool.connect();
      try {
        if (isStored) answerStart = new Promise(() => {});
        else await writer.query('BEGIN; LOCK TABLE messages IN EXCLUSIVE MODE');
        const message = await start(1);
        const lost = send(first, message);
        await vi.waitFor(
          async () => {
            if (isStored) return expect(starts).toHaveLength(1);
            const { rows } = await writer.query(
              `SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'messages'::regclass`,
            );
            expect(rows).toHaveLength(1);
          },
          { timeout: 30_000 },
        );
        first.child.kill('SIGKILL');
        // A stored sub-agent is named in the reply, which may be out already.
        const heard = await lost.reply;
        if (isStored && heard !== Code.Unavailable)
          expect(heard).toMatchObject({ childTurnId: starts[0].turnId });
        else expect(heard).toBe(Code.Unavailable);
        await writer.query('ROLLBACK');
        answerStart = undefined;
        // Go asks another server how it ended.
        reply = await send(second, message).reply;
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
      }

      // A stored sub-agent is found. Without one, Go hears that the server is gone and tries again.
      if (!isStored) {
        expect(reply).toBe(Code.Aborted);
        reply = await send(second, await start(2)).reply;
      }
      const [child, ...others] = await children();
      expect(others).toEqual([]);
      expect(reply).toMatchObject({ childTurnId: child.id });
      // The worker is told after the reply, maybe twice of the same one.
      await vi.waitFor(
        () =>
          expect(new Set(starts.map(({ turnId }) => turnId)), second.output()).toEqual(
            new Set([child.id]),
          ),
        { timeout: 20_000 },
      );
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

  describe('N107: the end of a turn', () => {
    const next = 'What comes next?';
    const turnId = 'op_1798459200000_agt_a_tpc_faults_go_0123456789abcdef';
    let notices: string[];
    let notified: Server;
    let answerNotice: Promise<unknown> | undefined;
    let event: TurnEvent;

    beforeEach(async () => {
      notices = [];
      answerNotice = undefined;
      notified = createServer(async (message, response) => {
        let body = '';
        for await (const part of message) body += part;
        notices.push(body);
        await answerNotice;
        response.end();
      }).listen(0, '127.0.0.1');
      await once(notified, 'listening');
      const { port } = notified.address() as AddressInfo;

      const at = new Date(Date.now() - 5000);
      await seed(db, {
        operation: {
          completedAt: new Date(),
          completionReason: 'done',
          id: turnId,
          metadata: {
            _hooks: [
              { id: 'told', type: 'onComplete', webhook: { url: `http://127.0.0.1:${port}` } },
            ],
          } as never,
          model: 'gpt-4o',
          provider: 'openai',
          startedAt: at,
          status: 'done',
        },
      });
      await useGo();
      const eventId = `finished-${Date.now()}`;
      const queued = await redisService.steerQueue.append(
        { threadId: null, topicId: ids.topic, userId: ids.user },
        {
          createdAt: Date.now(),
          followUpMode: 'queue',
          id: `follow-${eventId}`,
          request: { agentId: ids.agent, appContext: { topicId: ids.topic }, prompt: next },
          userId: ids.user,
        } as never,
        turnId,
      );
      expect(queued).toBe(1);
      event = create(TurnEventSchema, {
        epoch: 1n,
        eventId,
        kind: {
          case: 'finished',
          value: {
            elapsedMs: 5000n,
            finalMessageId: ids.assistant,
            reason: 'done',
            status: 'done',
          },
        },
        occurredAtMs: BigInt(Date.now()),
        scope,
        turnId,
      });
    });
    afterEach(async () => {
      notified.close();
      notified.closeAllConnections();
      // The turns that were started belong to the user of the next test as well.
      await db.delete(schema.agentOperations).where(eq(schema.agentOperations.userId, ids.user));
    });

    const deliver = ({ client }: Replica) =>
      client.onTurnEvent(event).then(
        () => 'confirmed',
        (error) => ConnectError.from(error).code,
      );
    /** The next turns, and the messages they answer. */
    const followed = async () => {
      const runs = await db.select().from(schema.agentOperations);
      const rows = await db.select().from(schema.messages).where(eq(schema.messages.content, next));
      return { messages: rows.length, turns: runs.filter(({ id }) => id !== turnId).length };
    };

    for (const moment of ['tells others', 'starts the next turn'] as const)
      it(`is worked on once when the server is killed while it ${moment}`, async () => {
        const [first, second] = await Promise.all([startReplica(), startReplica()]);
        const writer = await pool.connect();
        try {
          if (moment === 'tells others') answerNotice = new Promise(() => {});
          // Keeps the message of the next turn from being written.
          else await writer.query('BEGIN; LOCK TABLE messages IN EXCLUSIVE MODE');
          const lost = deliver(first);
          await vi.waitFor(
            async () => {
              expect(notices).toHaveLength(1);
              const { rows } = await writer.query(
                `SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'messages'::regclass`,
              );
              expect(rows).toHaveLength(moment === 'tells others' ? 0 : 1);
            },
            { timeout: 20_000 },
          );
          first.child.kill('SIGKILL');
          expect(await lost).toBe(Code.Unavailable);
        } finally {
          await writer.query('ROLLBACK');
          writer.release();
        }
        answerNotice = undefined;
        expect(await followed()).toEqual({ messages: 0, turns: 0 });

        // Nobody can tell yet that the first server is gone.
        expect(await deliver(second)).toBe(Code.Unavailable);
        await redis.del(`agent:turn:${deploymentId}:event:${event.eventId}:lease`);
        for (let time = 0; time < 3; time++) expect(await deliver(second)).toBe('confirmed');
        await vi.waitFor(() => expect(starts).toHaveLength(1), 10_000);
        expect(await followed()).toEqual({ messages: 1, turns: 1 });
        // One that was never answered is sent again, and says the same.
        expect(notices).toHaveLength(moment === 'tells others' ? 2 : 1);
        expect(new Set(notices).size).toBe(1);
      });
  });
});
