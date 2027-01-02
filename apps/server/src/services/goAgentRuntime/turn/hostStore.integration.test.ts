// @vitest-environment node
/**
 * Turns that began with their host keys in the main Redis, and turns with them in the Redis of the
 * engine, which go on among servers that start the other kind: with the real Go engine, two servers
 * behind one address, and two Redis.
 *
 * Runs like start/parity.integration.test.ts, and with `AGENT_RUNTIME_HOST_REAL_ENGINE_REDIS_URL`,
 * a disposable Redis that is not the one at `AGENT_RUNTIME_INTEROP_REDIS_URL`. It may run in cluster
 * mode.
 */
import { randomUUID } from 'node:crypto';
import type { AddressInfo, Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

import { getTestDatabaseUrl, getTestDB } from '@lobechat/database/test-utils';
import type { McpElicitationCall } from '@lobechat/mcp-elicitation/types';
import { and, asc, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TopicModel } from '@/database/models/topic';
import {
  agentOperations,
  agents,
  aiProviders,
  messagePlugins,
  messages,
  topics,
  userInstalledPlugins,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { registerTurnDeletion } from '@/database/utils/turnDeletion';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { mcpElicitationRouter } from '@/server/routers/lambda/mcpElicitation';
import { AiAgentService } from '@/server/services/aiAgent';
import { queueFollowUp } from '@/server/services/aiAgent/steerQueue/followUps';
import { deviceGateway } from '@/server/services/deviceGateway';
import * as deviceTunnel from '@/server/services/mcp/deviceTunnel';
import { ToolExecutionService } from '@/server/services/toolExecution';

import {
  createProducerElicitationHost,
  DeviceMcpRuntime,
  mcpInvocationFingerprint,
  McpInvocationRegistry,
  runProducedMcpCall,
} from '../../../../../../packages/device-mcp/src';
import { openVendor } from '../start/vendor.testHelper';
import { openWorker } from '../start/worker.testHelper';
import { drainDeleted, noteDeleted } from './deletion';
import { turnServices } from './services';

const { database, keysMove, way } = await vi.hoisted(async () => {
  const { privateKey } = process
    .getBuiltinModule('node:crypto')
    .generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.JWKS_KEY = JSON.stringify({
    keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'test' }],
  });
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `host-store-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';

  // This server reaches the Redis of the engine by a way that can be interrupted.
  const { AGENT_RUNTIME_HOST_REAL_ENGINE_REDIS_URL: engineUrl } = process.env;
  const { connect, createServer } = process.getBuiltinModule('node:net');
  const sockets = new Set<Socket>();
  const way = { close: () => {}, cut: () => {}, mend: () => {} };
  if (engineUrl) {
    const target = new URL(engineUrl);
    let open = true;
    const server = createServer((socket) => {
      if (!open) return void socket.destroy();
      const redis = connect(Number(target.port), target.hostname);
      for (const [own, other] of [
        [socket, redis],
        [redis, socket],
      ]) {
        sockets.add(own);
        own.on('error', () => {});
        own.on('close', () => {
          sockets.delete(own);
          other.destroy();
        });
        own.pipe(other);
      }
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    way.cut = () => {
      open = false;
      for (const socket of sockets) socket.destroy();
    };
    way.mend = () => {
      open = true;
    };
    way.close = () => {
      way.cut();
      server.close();
    };
    const url = new URL(engineUrl);
    url.port = String((server.address() as AddressInfo).port);
    process.env.AGENT_RUNTIME_REDIS_URL = url.href;
  }
  return { database: { current: undefined as unknown }, keysMove: { on: false }, way };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));
// Off, a turn begins as on a server of the last version, which did not mark it.
vi.mock('@/server/services/redis/agentRuntimeHost', async (original) => ({
  ...(await original<object>()),
  hasEngineRedis: () => keysMove.on,
}));

const { AGENT_RUNTIME_HOST_REAL_ENGINE_REDIS_URL: engineUrl } = process.env;
const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;
const userId = 'user_host_store';
const agentId = 'agt_host_store';
const topicId = 'tpc_host_store';
const model = { model: 'gpt-4o', provider: 'openai' };
const wait = { interval: 50, timeout: 30_000 };
const listSkills = { args: {}, id: 'call_1', name: 'builtin-skills____listSkills' };
const activate = (identifier: string) => ({
  args: { identifiers: [identifier] },
  id: 'call_0',
  name: 'lobe-activator____activateTools',
});

let db: LobeChatDatabase;
let vendor: Awaited<ReturnType<typeof openVendor>>;
let worker: Awaited<ReturnType<typeof openWorker>>;
/** Both without the way in between. */
let redis: { engine: Redis; main: Redis };

const services = () => turnServices(db, worker.deployment);
const run = {
  agentId,
  appContext: { topicId },
  clientCapabilities: ['go-v1' as const],
  interactiveStart: true,
  trigger: 'chat' as const,
  userInterventionConfig: { approvalMode: 'headless' as const },
};
const send = async (prompt: string, params: object = {}) => {
  const { operationId } = await new AiAgentService(db, userId).execAgent({
    ...run,
    prompt,
    ...params,
  });
  expect(operationId).toMatch(/^op_\d{13}_.+_go_[\da-f]{32}$/);
  return operationId;
};
const operations = () =>
  db
    .select()
    .from(agentOperations)
    .where(eq(agentOperations.userId, userId))
    .orderBy(asc(agentOperations.createdAt));
const reached = (turnId: string, status: string) =>
  vi.waitFor(async () => {
    const turn = (await operations()).find(({ id }) => id === turnId);
    expect(turn?.status, worker.log.slice(-5).join('')).toBe(status);
  }, wait);
const asked = (times: number) =>
  vi.waitFor(() => expect(vendor.requests.length).toBeGreaterThanOrEqual(times), wait);
const rows = () =>
  db.select().from(messages).where(eq(messages.topicId, topicId)).orderBy(asc(messages.createdAt));

/** What the servers keep about their turns, without the areas of the engine. */
const kept = async (of: Redis) => {
  const { AGENT_RUNTIME_DEPLOYMENT_ID: id } = worker.deployment;
  const found = await Promise.all(
    ['approval', 'child', 'steer', 'tool', 'turn'].map((area) => of.keys(`agent:${area}:${id}:*`)),
  );
  return found.flat().filter((key) => !/^agent:turn:[^:]+:(?:deleted|name|scan)/.test(key));
};
const forget = async () => {
  for (const of of [redis.main, redis.engine]) for (const key of await kept(of)) await of.del(key);
};

/** `on` is whether new turns are marked when the turn begins. It changes right after. */
const cases: [string, boolean][] = [
  ['in the main Redis', false],
  ['in the Redis of the engine', true],
];

describe.skipIf(!redisUrl || !engineUrl)(
  'the host keys of turns that begin differently',
  { timeout: 120_000 },
  () => {
    beforeAll(async () => {
      db = await getTestDB();
      database.current = db;
      redis = { engine: new Redis(engineUrl!), main: new Redis(redisUrl!) };
      vendor = await openVendor();
      worker = await openWorker({
        databaseUrl: await getTestDatabaseUrl(),
        db,
        hosts: 2,
        redisUrl: redisUrl!,
      });
    }, 300_000);

    afterAll(async () => {
      registerTurnDeletion();
      if (worker) await forget();
      worker?.close();
      vendor?.close();
      way.close();
      await db?.delete(users).where(eq(users.id, userId));
      for (const of of Object.values(redis ?? {})) of.disconnect();
    });

    beforeEach(async () => {
      await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
      await db.insert(users).values({ id: userId });
      const vault = await KeyVaultsGateKeeper.initWithEnvKey();
      await db.insert(aiProviders).values({
        enabled: true,
        id: 'openai',
        keyVaults: await vault.encrypt(
          JSON.stringify({ apiKey: 'sk-test-turn', baseURL: `${vendor.url}/v1` }),
        ),
        settings: {},
        source: 'builtin',
        userId,
      });
      await db.insert(agents).values({
        ...model,
        chatConfig: { enableAgentMode: true },
        id: agentId,
        plugins: [],
        systemRole: 'You answer in one sentence.',
        title: 'Turn',
        userId,
      });
      await db
        .insert(topics)
        .values({ agentId, id: topicId, metadata: { harness: 'go-v1' }, title: 'T', userId });
      await forget();
    });
    afterEach(() => void vi.restoreAllMocks());

    /** All turns still say what the first one was told, and nothing of them is elsewhere. */
    const expectKept = async (on: boolean) => {
      const marks = (await operations()).map(
        ({ metadata }) => (metadata?.turn as { hostStore?: string }).hostStore,
      );
      expect(marks).toEqual(marks.map(() => (on ? 'agent-runtime' : undefined)));
      const [used, unused] = on ? [redis.engine, redis.main] : [redis.main, redis.engine];
      expect(await kept(used)).not.toEqual([]);
      expect(await kept(unused)).toEqual([]);
    };

    describe.each(cases)('a turn that has them %s', (_when, on) => {
      beforeEach(() => {
        keysMove.on = on;
      });
      const throwSwitch = () => {
        keysMove.on = !on;
      };

      it('waits for an approval, and goes on with the settings it had', async () => {
        const form = {
          args: { fieldNames: ['TOKEN'], key: 'github-token', name: 'GitHub', type: 'kv-env' },
          id: 'call_1',
          name: 'lobe-creds____requestCredsInput',
        };
        vendor.plan([{ calls: [activate('lobe-creds')] }, { calls: [form] }, { text: 'Done.' }]);
        const turnId = await send('What can you do?', {
          userInterventionConfig: { approvalMode: 'auto-run' },
        });
        await reached(turnId, 'waiting_for_human');
        await vi.waitFor(async () => {
          const keys = await kept(on ? redis.engine : redis.main);
          expect(keys.filter((key) => key.startsWith('agent:approval:'))).toHaveLength(1);
        }, wait);
        throwSwitch();

        const [{ id }] = await db
          .select({ id: messagePlugins.id })
          .from(messagePlugins)
          .where(and(eq(messagePlugins.userId, userId), eq(messagePlugins.toolCallId, 'call_1')));
        await new AiAgentService(db, userId).execAgent({
          ...run,
          parentMessageId: id,
          prompt: '',
          resumeToolResult: {
            content: 'Credential saved.',
            outcome: 'submitted',
            parentMessageId: id,
            pluginState: { key: 'github-token' },
            toolCallId: 'call_1',
          },
        });
        await reached(turnId, 'done');
        expect((await rows()).at(-1)!.content).toBe('Done.');
        await expectKept(on);
      });

      it('has the question of an MCP server on a computer answered', async () => {
        const questions = mcpElicitationRouter.createCaller({ userId } as never);
        const mcpServer = {
          args: [
            fileURLToPath(
              new URL(
                '../../../../../../src/libs/mcp/__tests__/fixtures/legacyElicitationStdio.mjs',
                import.meta.url,
              ),
            ),
          ],
          command: process.execPath,
          name: 'asker',
          type: 'stdio' as const,
        };
        const runtime = new DeviceMcpRuntime({
          getMediaUrl: async (key) => key,
          uploadMedia: async () => undefined,
        });
        await db.insert(userInstalledPlugins).values({
          customParams: { mcp: mcpServer },
          identifier: 'asker',
          manifest: {
            api: [
              {
                description: 'Asks.',
                name: 'form',
                parameters: { properties: {}, type: 'object' },
              },
            ],
            identifier: 'asker',
            meta: { title: 'Asker' },
          } as never,
          type: 'customPlugin',
          userId,
        });
        await db
          .update(agents)
          .set({ plugins: ['asker'] })
          .where(eq(agents.id, agentId));
        vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
        vi.spyOn(deviceTunnel, 'findPersonalMcpDevice').mockResolvedValue({
          clientKinds: ['cli'],
          deviceId: 'computer',
        });
        const sent = vi
          .spyOn(deviceGateway, 'executeMcpCall')
          .mockImplementation(async ({ apiName, arguments: args, params }) => {
            const call = params.elicitation as McpElicitationCall;
            const { content, state, success } = await runProducedMcpCall({
              call,
              execute: () =>
                runtime.runTool(mcpServer, apiName, args, {
                  interaction: {
                    host: createProducerElicitationHost(call, {
                      requestInput: (input) => questions.legacyRequest(input) as never,
                    }),
                    signal: AbortSignal.timeout(call.deadline - Date.now()),
                  },
                }),
              fingerprint: mcpInvocationFingerprint(mcpServer, apiName, args),
              invocations: new McpInvocationRegistry(),
              producerId: randomUUID(),
              scope: 'computer',
              server: { beginProducer: (input) => questions.beginProducer(input) },
            });
            return { content, state, success };
          });
        vendor.plan([
          { calls: [activate('asker')] },
          { calls: [{ args: {}, id: 'call_1', name: 'asker____form' }] },
          { text: 'Done.' },
        ]);
        const turnId = await send('What can you do?');
        for (const label of ['answer 1', 'answer 2']) {
          const [question] = await vi.waitFor(async () => {
            const pending = await questions.pending({ topicId });
            expect(pending).toHaveLength(1);
            return pending;
          }, wait);
          throwSwitch();
          await questions.resolve({
            itemId: question.id,
            resolutionRequestId: randomUUID(),
            responses: { input: { action: 'accept', content: { label } } },
          });
        }
        await reached(turnId, 'done');
        await runtime.dispose();
        expect(sent).toHaveBeenCalledOnce();
        expect((await rows()).findLast(({ role }) => role === 'tool')!.content).toBe(
          'saved:answer 2',
        );
        await expectKept(on);
      });

      it('hands its Redis to the sub-agent it starts afterwards', async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        const subAgent = {
          args: { agentId, description: 'Look it up', instruction: 'Look up the color.' },
          id: 'call_1',
          name: 'lobe-agent____callSubAgent',
        };
        vendor.plan([
          { calls: [activate('lobe-agent')], hold: promise },
          { calls: [subAgent] },
          { text: 'The color is red.' },
          { text: 'It is red.' },
        ]);
        const turnId = await send('Which color is it?');
        await asked(1);
        throwSwitch();
        resolve();
        await reached(turnId, 'done');
        expect(await operations()).toMatchObject([
          { parentOperationId: null, status: 'done' },
          { parentOperationId: turnId, status: 'done' },
        ]);
        expect(vendor.requests.at(-1)!.body).toContain('The color is red.');
        await expectKept(on);
      });

      it('leaves a message it did not take in to the next turn', async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        vendor.plan([{ hold: promise, text: 'Red.' }, { text: 'Two.' }, { text: 'Three.' }]);
        const first = await send('One?');
        await asked(1);
        const scope = { threadId: null, topicId, userId };
        // The queue remembers a message that was delivered by its ID.
        const id = randomUUID();
        const steer = () =>
          queueFollowUp(
            { db, userId },
            {
              followUpMode: 'steer',
              id,
              request: { ...run, prompt: 'Be brief.' } as never,
              scope,
            },
          );
        expect(await steer()).toMatchObject({ queued: true });
        await new AiAgentService(db, userId).interruptTask({ operationId: first, topicId });
        await reached(first, 'interrupted');
        resolve();
        await vi.waitFor(async () => {
          const keys = await kept(on ? redis.engine : redis.main);
          expect(keys.filter((key) => key.includes(':returned:'))).toHaveLength(1);
        }, wait);
        throwSwitch();

        const second = await send('Two?');
        await reached(second, 'done');
        await vi.waitFor(async () => {
          expect((await operations()).map(({ status }) => status)).not.toContain('running');
          const said = (await rows()).filter(({ role }) => role === 'user');
          expect(said.filter(({ content }) => content === 'Be brief.')).toHaveLength(1);
        }, wait);
        const marks = (await operations()).map(
          ({ metadata }) => (metadata?.turn as { hostStore?: string }).hostStore,
        );
        const later = marks.slice(1);
        expect(marks[0]).toBe(on ? 'agent-runtime' : undefined);
        expect(later).toEqual(later.map(() => (on ? undefined : 'agent-runtime')));
        // Who asks again is told that it is there, and no turn gets it a second time.
        await steer();
        await new Promise((done) => {
          setTimeout(done, 500);
        });
        const said = (await rows()).filter(({ content }) => content === 'Be brief.');
        expect(said).toHaveLength(1);
      });

      it('is cleaned up when its conversation is deleted', async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        const { AGENT_RUNTIME_DEPLOYMENT_ID: deploymentId } = worker.deployment;
        const { all, shared } = services().stores;
        registerTurnDeletion(async (tx, deleted) => {
          await noteDeleted(tx, deleted, { deploymentId, store: shared });
        });
        vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'Done.' }]);
        const turnId = await send('What can you do?');
        await asked(1);
        const ofEngine = () => redis.main.keys(`*{${turnId}}*`);
        expect(await ofEngine()).not.toEqual([]);
        throwSwitch();

        await new TopicModel(db, userId).delete(topicId);
        await vi.waitFor(async () => {
          await drainDeleted(services());
          expect(await ofEngine(), worker.log.slice(-5).join('')).toEqual([]);
        }, wait);
        resolve();
        await reached(turnId, 'interrupted');
        expect(vendor.requests).toHaveLength(1);
        for (const store of all) expect(await store.claim('turn:deleted', 10, 1)).toEqual([]);
      });
    });

    it('waits for the Redis of its keys, and runs its tool once', async () => {
      keysMove.on = true;
      const { promise, resolve } = Promise.withResolvers<void>();
      const { executeTool } = ToolExecutionService.prototype;
      const tool = vi
        .spyOn(ToolExecutionService.prototype, 'executeTool')
        .mockImplementation(function (this: ToolExecutionService, ...args) {
          return executeTool.apply(this, args);
        });
      vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'Done.' }]);
      const turnId = await send('What can you do?');
      await asked(1);
      way.cut();
      resolve();
      await new Promise((done) => {
        setTimeout(done, 5000);
      });
      expect(tool).not.toHaveBeenCalled();
      expect(vendor.requests).toHaveLength(1);
      expect((await operations())[0].status).toBe('running');

      way.mend();
      await reached(turnId, 'done');
      expect(tool).toHaveBeenCalledOnce();
      expect((await rows()).at(-1)!.content).toBe('Done.');
      await expectKept(true);
    });
  },
);
