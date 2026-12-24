// @vitest-environment node
/**
 * What a user does to a turn, and reads of it, against the real Go engine.
 *
 * Runs like start/parity.integration.test.ts.
 */
import { createHash } from 'node:crypto';

import { countRequestPayloadTokens } from '@lobechat/context-engine';
import { getTestDatabaseUrl, getTestDB } from '@lobechat/database/test-utils';
import { asc, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TopicModel } from '@/database/models/topic';
import { agentOperations, agents, aiProviders, messages, topics, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { registerLoopDeletion } from '@/database/utils/loopDeletion';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AiAgentService } from '@/server/services/aiAgent';
import {
  listFollowUps,
  queueFollowUp,
  withdrawFollowUp,
} from '@/server/services/aiAgent/steerQueue/followUps';

import { openVendor } from '../start/vendor.testHelper';
import { openWorker } from '../start/worker.testHelper';
import { contextSummary, previewContext } from './context';
import { drainDeleted, noteDeleted } from './deletion';
import { switchModel } from './model';
import { turnServices } from './services';
import { turnSnapshot } from './view';

const { database } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.LOOP_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `turn-${process.pid}`;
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
const userId = 'user_turn_worker';
const agentId = 'agt_turn_worker';
const topicId = 'tpc_turn_worker';
const caller = { userId };
const model = { model: 'gpt-4o', provider: 'openai' };
const scope = { threadId: null, topicId, userId };
const wait = { interval: 50, timeout: 30_000 };
const listSkills = { args: {}, id: 'call_1', name: 'builtin-skills____listSkills' };

let db: LobeChatDatabase;
let vendor: Awaited<ReturnType<typeof openVendor>>;
let worker: Awaited<ReturnType<typeof openWorker>>;
let redis: Redis;

const services = () => turnServices(db, worker.deployment);
const ended = (turnId: string) =>
  vi.waitFor(async () => {
    const [{ status }] = await db
      .select({ status: agentOperations.status })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(status, worker.log.slice(-5).join('')).toBe('done');
  }, wait);
const asked = (times: number) =>
  vi.waitFor(() => expect(vendor.requests.length).toBeGreaterThanOrEqual(times), wait);
const body = (index: number) => JSON.parse(vendor.requests[index].body);
const send = async (prompt: string) => {
  const { operationId } = await new AiAgentService(db, userId).execAgent({
    agentId,
    appContext: { topicId },
    clientCapabilities: ['go-v1'],
    interactiveStart: true,
    prompt,
    trigger: 'chat',
    userInterventionConfig: { approvalMode: 'headless' },
  });
  expect(operationId).toMatch(/^op_go_/);
  return operationId;
};
const steer = (id: string, prompt: string) =>
  queueFollowUp(
    { db, userId },
    {
      followUpMode: 'steer',
      id,
      request: {
        agentId,
        appContext: { topicId },
        prompt,
        userInterventionConfig: { approvalMode: 'headless' },
      } as never,
      scope,
    },
  );
const rows = () =>
  db.select().from(messages).where(eq(messages.topicId, topicId)).orderBy(asc(messages.createdAt));
/** What the engine keeps of a turn, all of it below the digest of its ID. */
const kept = (turnId: string) =>
  redis.keys(`*${createHash('sha256').update(turnId).digest('hex')}*`);

describe.skipIf(!directory || !redisUrl)('a turn of the real engine', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    db = await getTestDB();
    database.current = db;
    redis = new Redis(redisUrl!);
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

  afterAll(async () => {
    registerLoopDeletion();
    worker?.close();
    vendor?.close();
    await db?.delete(users).where(eq(users.id, userId));
    redis?.disconnect();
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
  });

  it('is shown while it answers and after it ended', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ hold: promise, text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);

    const live = await vi.waitFor(async () => {
      const found = await turnSnapshot(services(), caller, turnId);
      expect(found.text).toBe('I can write.');
      return found;
    }, wait);
    expect(live).toMatchObject({ ...model, scope: 'owner', status: 'running', turnId });
    const answer = (await rows()).at(-1)!;
    expect(live.messageId).toBe(answer.id);

    resolve();
    await ended(turnId);
    expect(await turnSnapshot(services(), caller, turnId)).toMatchObject({
      messageId: answer.id,
      openCalls: [],
      status: 'done',
      text: 'I can write.',
    });
  });

  it('is measured as the request that is really sent', async () => {
    vendor.plan([{ calls: [listSkills], text: 'Let me see.' }, { text: 'I can write.' }]);
    const first = await send('What can you do?');
    await ended(first);

    const preview = await previewContext(services(), caller, { ...model, agentId, topicId });
    vendor.plan([{ text: 'A poem.' }]);
    const second = await send('Then write something.');
    await ended(second);

    const { messages: sent, tools } = body(0);
    expect(sent.at(-1)).toMatchObject({ role: 'user' });
    const typed = countRequestPayloadTokens({ messages: [sent.at(-1)] });
    const all = countRequestPayloadTokens({ messages: sent, tools });
    expect(preview.input).toBe(all.total - typed.total);
    expect(preview).toMatchObject({ ...model, compression: 'none', estimated: true });

    const summary = await contextSummary(services(), caller, second);
    expect(summary.last).toMatchObject({ estimated: false, input: 10 });
    expect(summary.attempts).toHaveLength(1);
  });

  const chosen = { commandId: 'switch-1', model: 'gpt-4.1-mini', provider: 'openai' };
  /** Chooses another model while the first answer is being written. */
  const switchDuringAnswer = async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);
    // A client that lost the reply sends the command again.
    await switchModel(services(), caller, turnId, chosen, worker.deployment);
    await switchModel(services(), caller, turnId, chosen, worker.deployment);
    resolve();
    await ended(turnId);
    return turnId;
  };

  it('goes on with the model somebody chose', async () => {
    const turnId = await switchDuringAnswer();
    expect([0, 1].map((index) => body(index).model)).toEqual(['gpt-4o', 'gpt-4.1-mini']);
    expect(body(1).tools).toEqual(body(0).tools);
    expect((await rows()).at(-1)).toMatchObject({ content: 'I can write.', model: 'gpt-4.1-mini' });
    await expect(
      switchModel(services(), caller, turnId, { ...chosen, commandId: 'late' }, worker.deployment),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  // The engine names the new model for the answer the old one was still writing.
  it.fails('keeps the model of the answer that was being written', async () => {
    const turnId = await switchDuringAnswer();
    const answers = (await rows()).filter(({ role }) => role === 'assistant');
    const [{ cost }] = await db
      .select({ cost: agentOperations.cost })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    const used = ['gpt-4o', 'gpt-4.1-mini'];
    expect(answers.map(({ model }) => model)).toEqual(used);
    expect(cost).toMatchObject({ llm: { byModel: used.map((model) => ({ model })) } });
  });

  it('takes a message in once, and not one that was withdrawn', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);
    expect(await steer('steer-1', 'Be brief.')).toMatchObject({ queued: true });
    expect(await steer('steer-1', 'Be brief.')).toMatchObject({ queued: true });
    expect(await steer('steer-2', 'Be long.')).toMatchObject({ queued: true });
    expect((await listFollowUps({ db }, scope)).map(({ id }) => id)).toEqual([
      'steer-1',
      'steer-2',
    ]);
    expect(await withdrawFollowUp({ db }, scope, 'steer-2')).toMatchObject({ removed: true });
    expect((await listFollowUps({ db }, scope)).map(({ id }) => id)).toEqual(['steer-1']);
    resolve();
    await ended(turnId);

    const users = (await rows()).filter(({ role }) => role === 'user');
    expect(users.map(({ content }) => content)).toEqual(['What can you do?', 'Be brief.']);
    const second = vendor.requests[1].body;
    expect(second.split('Be brief.')).toHaveLength(2);
    expect(second).not.toContain('Be long.');
    // Too late, and the message is not sent anew.
    expect(await withdrawFollowUp({ db }, scope, 'steer-1')).toMatchObject({ removed: false });
    expect(await listFollowUps({ db }, scope)).toEqual([]);
  });

  it('ends and leaves nothing behind when its conversation is deleted', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const { store } = services();
    registerLoopDeletion(async (tx, deleted) => {
      await noteDeleted(tx, deleted, { deploymentId: worker.deployment.LOOP_DEPLOYMENT_ID, store });
    });
    vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);
    expect(await kept(turnId)).not.toEqual([]);

    await new TopicModel(db, userId).delete(topicId);
    await vi.waitFor(async () => {
      await drainDeleted(services());
      expect(await kept(turnId), worker.log.slice(-5).join('')).toEqual([]);
    }, wait);
    resolve();
    await new Promise((done) => setTimeout(done, 1000));
    expect(vendor.requests).toHaveLength(1);
    expect(await kept(turnId)).toEqual([]);
    expect(await store.claim('deleted', 10, 1)).toEqual([]);
  });
});
