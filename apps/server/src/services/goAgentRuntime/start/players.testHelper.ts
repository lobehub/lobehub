/**
 * Plays a conversation on the previous engine and on the Go engine, and compares
 * what the vendor receives and what is stored. The test file mocks
 * `getServerDB` to give `database.current`.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { isGoOperation } from '@lobechat/const/operationId';
import { getTestDatabaseUrl, getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { expect, vi } from 'vitest';

import {
  agentOperations,
  agents,
  aiProviders,
  messagePlugins,
  messages,
  threads,
  topics,
  users,
} from '@/database/schemas';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AiAgentService } from '@/server/services/aiAgent';
import { queueFollowUp } from '@/server/services/aiAgent/steerQueue/followUps';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { redisService } from '@/server/services/redis';
import type { TurnLogFields } from '@/server/utils/goAgentRuntimeLog';

import { type Builder, letBuild } from './firstRequest.testHelper';
import {
  agentId,
  type Engine,
  now,
  operationsOf,
  type Scenario,
  storedIn,
  topicId,
  userId,
} from './flow.testHelper';
import { openVendor } from './vendor.testHelper';
import { openWorker } from './worker.testHelper';

export const scope = { threadId: null, topicId, userId };

interface RedisClient {
  del: (...keys: string[]) => Promise<number>;
  disconnect: () => void;
  keys: (pattern: string) => Promise<string[]>;
}

export async function openPlayers(
  database: { current: unknown },
  redisUrl: string,
  redis: RedisClient,
  env?: Record<string, string>,
) {
  const db = await getTestDB();
  database.current = db;
  const vendor = await openVendor();
  const worker = await openWorker({ databaseUrl: await getTestDatabaseUrl(), db, env, redisUrl });
  let played = 0;
  /** Names what no two runs may share. */
  const nextId = () => ++played;
  const newIds = () => {
    const id = nextId();
    return { assistantMessageId: `msg_answer_${id}`, userMessageId: `msg_question_${id}` };
  };
  const operations = () => operationsOf(db);

  const handedOver: TurnLogFields[] = [];

  /** `builder` is who builds the first request of each turn on Go. */
  const play = async (scenario: Scenario, engine: Engine, builder: Builder = 'host') => {
    const building = letBuild(builder);
    try {
      return await playScenario(scenario, engine);
    } finally {
      const turns = building.end();
      handedOver.push(...turns);
      const built = turns.map(({ firstRequestBy }) => firstRequestBy);
      expect(new Set(built)).toEqual(new Set(built.length > 0 ? [builder] : []));
    }
  };

  const playScenario = async (scenario: Scenario, engine: Engine) => {
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
    for (const { id } of (await redisService.steerQueue.snapshot(scope)).waiting)
      await redisService.steerQueue.remove(scope, id);
    await db.insert(users).values({ id: userId });
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    await db.insert(aiProviders).values({
      enabled: true,
      id: 'openai',
      keyVaults: await vault.encrypt(
        JSON.stringify({ apiKey: 'sk-test-flow', baseURL: `${vendor.url}/v1` }),
      ),
      settings: {},
      source: 'builtin',
      userId,
    });
    await db.insert(agents).values({
      chatConfig: { enableAgentMode: true },
      id: agentId,
      model: 'gpt-4o',
      plugins: [],
      provider: 'openai',
      systemRole: 'You answer in one sentence.',
      title: 'Flow',
      ...scenario.agent,
      userId,
    });
    await db.insert(topics).values({
      agentId,
      createdAt: now,
      id: topicId,
      metadata: engine === 'go-v1' && !scenario.before ? { harness: 'go-v1' } : {},
      title: 'A conversation',
      updatedAt: now,
      userId,
    });
    await scenario.prepare?.(db);
    const stored = () => (scenario.read ?? storedIn)(db);
    vendor.plan(scenario.replies, scenario.replyTo);

    const service = new AiAgentService(db, userId);
    const send = async (
      params: Partial<InternalExecAgentParams>,
      start: NonNullable<Scenario['start']> = (request) => service.execAgent(request),
    ) => {
      const result = await start({
        agentId,
        appContext: { topicId },
        clientCapabilities: ['go-v1'],
        interactiveStart: true,
        prompt: '',
        sentAt: now,
        trigger: 'chat',
        ...params,
      } as InternalExecAgentParams);
      return result.operationId;
    };
    const until = (...statuses: string[]) =>
      vi.waitFor(
        async () => {
          const run = (await operations()).findLast(({ threadId }) => !threadId)!;
          if (!statuses.includes(run.status) && ['error', 'interrupted'].includes(run.status))
            throw new Error(`${run.status}: ${JSON.stringify(run.error)}`);
          expect(statuses, JSON.stringify(await stored())).toContain(run.status);
        },
        { interval: 100, timeout: 45_000 },
      );
    const operationId = await send(
      {
        clientIds: newIds(),
        prompt: 'What can you do?',
        userInterventionConfig: { approvalMode: 'headless' },
        ...scenario.send,
      },
      scenario.start,
    );
    expect(isGoOperation(operationId)).toBe(engine === 'go-v1' && !scenario.before);
    const noted: unknown[] = [];
    await scenario.act?.({
      db,
      engine,
      hourLater: async () => {
        const rows = await db
          .select({ id: messages.id })
          .from(messages)
          .where(eq(messages.topicId, topicId));
        for (const { id } of rows) await redisService.contextReplay.discard(userId, id);
        const kept = await redis.keys(`agent:context:*:${userId}:*`);
        const [run] = (await operations()).slice(-1);
        if (isGoOperation(run.id)) expect(kept).not.toHaveLength(0);
        if (kept.length > 0) await redis.del(...kept);
      },
      moveTopic: async () => {
        if (engine === 'go-v1')
          await db
            .update(topics)
            .set({ metadata: { harness: 'go-v1' } })
            .where(eq(topics.id, topicId));
      },
      note: async () => {
        noted.push(await stored());
      },
      operationId,
      send: (params) => send(params),
      service,
      until,
      vendorAsked: (times) =>
        vi.waitFor(() => expect(vendor.requests.length).toBeGreaterThanOrEqual(times), {
          interval: 20,
          timeout: 45_000,
        }),
      waitingCalls: async () => {
        const rows = await db
          .select({
            intervention: messagePlugins.intervention,
            messageId: messagePlugins.id,
            toolCallId: messagePlugins.toolCallId,
          })
          .from(messagePlugins)
          .where(eq(messagePlugins.userId, userId));
        return rows
          .filter(({ intervention }) => intervention?.status === 'pending')
          .map(({ intervention, messageId, toolCallId }) => ({
            batchId: intervention!.batchId!,
            messageId,
            toolCallId: toolCallId!,
          }));
      },
    });
    await until(scenario.end ?? 'done');
    // Some rows follow the end of the run.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const names = [
      ...(await operations()).map(({ id }) => [id, 'op']),
      ...(await db.select().from(threads).where(eq(threads.userId, userId))).map(({ id }) => [
        id,
        'thread',
      ]),
    ];
    const requests = vendor.requests.map(({ body, path }) => ({
      body: names
        .reduce((text, [id, name]) => text.replaceAll(id, name), body)
        // A message that waits is dated by when it was queued.
        .replaceAll(/sent_at time=\\"(?!2026-03-04)[^"]+"/g, 'sent_at time=\\"later\\"'),
      path,
    }));
    const { speakerOf } = scenario;
    return {
      requests: speakerOf
        ? requests
            .map((request) => ({ ...request, speaker: speakerOf(request.body) }))
            .sort((a, b) => a.speaker.localeCompare(b.speaker))
        : requests,
      stored: [...noted, await stored()],
    };
  };

  /**
   * What the previous engine says and Go does not, when that is one message more
   * and every other byte is the same.
   */
  const onlyPrevious = (previous: string, now: string) => {
    if (previous === now) return;
    const said = JSON.parse(previous);
    const { messages } = JSON.parse(now);
    const at = said.messages.findIndex(
      (message: unknown, index: number) => !isDeepStrictEqual(message, messages[index]),
    );
    const message = said.messages[at];
    // On failure the test shows where the two really differ.
    expect(JSON.stringify({ ...said, messages: messages.toSpliced(at, 0, message) })).toBe(
      previous,
    );
    expect(JSON.stringify({ ...said, messages })).toBe(now);
    return message;
  };

  /**
   * Both engines have to ask the same, and Go too when it builds the first request
   * of a turn by itself. A turn does not read its history again, so
   * what others write meanwhile reaches only the previous engine: with `reread`
   * such messages are not a failure but returned, for the test to say which it
   * expects. Nothing is taken out of a request before it is compared.
   */
  const compare = async (scenario: () => Scenario, { reread = false } = {}) => {
    const expected = await play(scenario(), 'legacy');
    const outcomes = [];
    for (const builder of ['host', 'engine'] as const)
      outcomes.push(await compareGo(scenario(), expected, builder, reread));
    expect(outcomes[1]).toEqual(outcomes[0]);
    return { ...expected, onlyInPrevious: outcomes[0] };
  };

  const compareGo = async (
    scenario: Scenario,
    expected: Awaited<ReturnType<typeof play>>,
    builder: Builder,
    reread: boolean,
  ) => {
    worker.log.length = 0;
    const actual = await play(scenario, 'go-v1', builder).catch((error) => {
      throw new Error(`first request by ${builder}: ${error}\n${worker.log.join('')}`);
    });
    if (process.env.AGENT_RUNTIME_INTEROP_DUMP)
      writeFileSync(
        path.join(
          process.env.AGENT_RUNTIME_INTEROP_DUMP,
          `${expect.getState().currentTestName}-${builder}.json`.replaceAll(/[^\w.]+/g, '-'),
        ),
        JSON.stringify({ actual, expected, log: worker.log.join('') }, null, 1),
      );
    if (!reread) expect(actual.requests, `first request by ${builder}`).toEqual(expected.requests);
    expect(actual.requests).toHaveLength(expected.requests.length);
    const onlyInPrevious = actual.requests.flatMap((request, index) => {
      const { body, ...rest } = expected.requests[index];
      expect(request).toMatchObject(rest);
      const message = onlyPrevious(body, request.body);
      return message ? [{ message, request: index }] : [];
    });
    expect(actual.stored).toEqual(expected.stored);
    expect(worker.log.join('')).not.toContain('context differs');
    return onlyInPrevious;
  };

  /** Sends a message while a run is at work or waits. */
  const queue = async (
    prompt: string,
    followUpMode: 'queue' | 'steer' = 'steer',
    userInterventionConfig: InternalExecAgentParams['userInterventionConfig'] = {
      approvalMode: 'headless',
    },
  ) => {
    const id = `follow_${nextId()}`;
    const outcome = await queueFollowUp(
      { db, userId },
      {
        followUpMode,
        id,
        request: {
          agentId,
          appContext: { topicId },
          clientIds: {
            assistantMessageId: `msg_answer_${id}`,
            userMessageId: `msg_question_${id}`,
          },
          prompt,
          userInterventionConfig,
        } as never,
        scope,
      },
    );
    expect(outcome).toMatchObject({ queued: true });
  };
  return {
    close: () => {
      worker.close();
      vendor.close();
      redis.disconnect();
    },
    compare,
    db,
    /** What was logged for each turn that Go was given. */
    handedOver,
    newIds,
    play,
    queue,
    vendor,
    worker,
  };
}

export type Players = Awaited<ReturnType<typeof openPlayers>>;
