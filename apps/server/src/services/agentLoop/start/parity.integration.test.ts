// @vitest-environment node
/**
 * Sends the same conversations through the previous engine and through the Go
 * engine, and compares what a model vendor receives, byte for byte.
 *
 * Needs a checkout of lobehub-go, a PostgreSQL server and a Redis server:
 *   LOOP_INTEROP_GO_DIR=../lobehub-go LOOP_INTEROP_REDIS_URL=redis://127.0.0.1:6379/9 \
 *   TEST_SERVER_DB=1 DATABASE_TEST_URL=postgres://... vitest run <this file>
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { getTestDatabaseUrl, getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  agentOperations,
  agents,
  aiProviders,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AiAgentService } from '@/server/services/aiAgent';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import { openVendor, type Reply } from './vendor.testHelper';
import { openWorker } from './worker.testHelper';

const { database } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return { database: { current: undefined as unknown } };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));

const { LOOP_INTEROP_GO_DIR: directory, LOOP_INTEROP_REDIS_URL: redisUrl } = process.env;
const userId = 'user_parity';
const agentId = 'agt_parity';
const topicId = 'tpc_parity';
const now = new Date('2026-03-04T05:06:07Z');

/** Two finished rounds, one of them with a tool. */
const earlier = async (db: LobeChatDatabase) => {
  const at = (seconds: number) => ({
    agentId,
    createdAt: new Date(now.getTime() - 600_000 + seconds * 1000),
    topicId,
    updatedAt: new Date(now.getTime() - 600_000 + seconds * 1000),
    userId,
  });
  const call = {
    apiName: 'calculate',
    arguments: '{"expression":"1 + 1"}',
    id: 'call_old',
    identifier: 'lobe-calculator',
    type: 'builtin' as const,
  };
  await db.insert(messages).values([
    { ...at(0), content: 'Hello', id: 'msg_1', role: 'user' },
    { ...at(1), content: 'Hi.', id: 'msg_2', parentId: 'msg_1', role: 'assistant' },
    { ...at(2), content: 'What is 1 + 1?', id: 'msg_3', parentId: 'msg_2', role: 'user' },
    { ...at(3), content: '', id: 'msg_4', parentId: 'msg_3', role: 'assistant', tools: [call] },
    { ...at(4), content: '2', id: 'msg_5', parentId: 'msg_4', role: 'tool' },
    { ...at(5), content: 'It is 2.', id: 'msg_6', parentId: 'msg_5', role: 'assistant' },
  ]);
  await db.insert(messagePlugins).values({ ...call, id: 'msg_5', toolCallId: call.id, userId });
};

interface Scenario {
  agent?: Partial<typeof agents.$inferInsert>;
  model: string;
  /** Adds rows to the conversation before the message is sent. */
  prepare?: (db: LobeChatDatabase) => Promise<unknown>;
  provider: string;
  replies: Reply[];
  send?: Partial<InternalExecAgentParams>;
  settings?: (typeof aiProviders.$inferInsert)['settings'];
}

describe.skipIf(!directory || !redisUrl)('requests of both engines', () => {
  let db: LobeChatDatabase;
  let vendor: Awaited<ReturnType<typeof openVendor>>;
  let worker: Awaited<ReturnType<typeof openWorker>>;

  beforeAll(async () => {
    db = await getTestDB();
    database.current = db;
    vendor = await openVendor();
    worker = await openWorker({
      databaseUrl: await getTestDatabaseUrl(),
      db,
      directory: directory!,
      redisUrl: redisUrl!,
    });
    for (const [name, value] of Object.entries(worker.deployment))
      process.env[name] = String(value);
  }, 300_000);

  afterAll(() => {
    worker?.close();
    vendor?.close();
  });

  const run = async (scenario: Scenario, engine: 'go-v1' | 'legacy') => {
    const { model, provider } = scenario;
    await db.delete(users).where(eq(users.id, userId));
    await db.insert(users).values({ id: userId });
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    await db.insert(aiProviders).values({
      enabled: true,
      id: provider,
      keyVaults: await vault.encrypt(
        JSON.stringify({ apiKey: 'sk-test-parity', baseURL: `${vendor.url}/v1` }),
      ),
      settings: scenario.settings ?? {},
      source: 'builtin',
      userId,
    });
    await db.insert(agents).values({
      chatConfig: {},
      id: agentId,
      model,
      plugins: [],
      provider,
      systemRole: 'You answer in one sentence.',
      title: 'Parity',
      ...scenario.agent,
      userId,
    });
    await db.insert(topics).values({
      agentId,
      createdAt: now,
      id: topicId,
      metadata: engine === 'go-v1' ? { harness: 'go-v1' } : {},
      title: 'A conversation',
      updatedAt: now,
      userId,
    });
    await scenario.prepare?.(db);

    vendor.plan(scenario.replies);
    const { operationId } = await new AiAgentService(db, userId).execAgent({
      agentId,
      appContext: { topicId },
      clientCapabilities: ['go-v1'],
      clientIds: { assistantMessageId: 'msg_answer', userMessageId: 'msg_question' },
      interactiveStart: true,
      prompt: 'How much is 6 times 7?',
      sentAt: now,
      trigger: 'chat',
      userInterventionConfig: { approvalMode: 'headless' },
      ...scenario.send,
    });
    expect(operationId.startsWith('op_go_')).toBe(engine === 'go-v1');
    await vi.waitFor(
      async () => {
        const [operation] = await db
          .select()
          .from(agentOperations)
          .where(eq(agentOperations.id, operationId));
        if (['error', 'interrupted'].includes(operation.status))
          throw new Error(`${operation.status}: ${JSON.stringify(operation.error)}`);
        expect(operation.status).toBe('done');
      },
      { interval: 100, timeout: 30_000 },
    );
    return vendor.requests.map(({ body, path }) => ({
      body: body.replaceAll(operationId, 'op_id'),
      path,
    }));
  };

  /** Both engines have to ask the same, for every request of the turn. */
  const compare = async (scenario: Scenario) => {
    const expected = await run(scenario, 'legacy');
    worker.log.length = 0;
    const actual = await run(scenario, 'go-v1').catch((error) => {
      throw new Error(`${error}\n${worker.log.join('')}`);
    });
    if (process.env.LOOP_INTEROP_DUMP)
      writeFileSync(
        join(
          process.env.LOOP_INTEROP_DUMP,
          `${expect.getState().currentTestName}.json`.replaceAll(/[^\w.]+/g, '-'),
        ),
        JSON.stringify({ actual, expected }, null, 1),
      );
    expect(expected).toHaveLength(scenario.replies.length);
    expect(actual).toEqual(expected);
    expect(worker.log.join('')).not.toContain('context differs');
  };

  const calculate = (id: string): Reply => ({
    calls: [
      {
        args: { expression: '6 * 7' },
        id,
        name: 'lobe-calculator____calculate____builtin',
      },
    ],
    text: 'Let me calculate.',
  });
  const vendors = [
    ['anthropic', 'claude-sonnet-4-5-20250929'],
    ['openai', 'gpt-4o'],
    ['openai', 'gpt-5'],
    ['google', 'gemini-2.5-pro'],
    ['deepseek', 'deepseek-chat'],
  ] as const;

  describe.each(vendors)('%s %s', { timeout: 120_000 }, (provider, model) => {
    it('plain chat', async () => {
      await compare({ model, provider, replies: [{ text: '42.' }] });
    });

    it('a tool call in agent mode', async () => {
      await compare({
        agent: { chatConfig: { enableAgentMode: true }, plugins: ['lobe-calculator'] },
        model,
        provider,
        replies: [calculate('call_1'), { text: 'It is 42.' }],
      });
    });

    it('a tool call after earlier messages', async () => {
      await compare({
        agent: { plugins: ['lobe-calculator'] },
        model,
        prepare: earlier,
        provider,
        replies: [calculate('call_2'), { text: 'It is 42.' }],
      });
    });
  });
});
