// @vitest-environment node
/**
 * Plays the same conversations on the previous engine and on the Go engine, with
 * what a user does in the middle, and compares what the model vendor receives
 * and what the database holds in the end.
 *
 * Runs like parity.integration.test.ts.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { getTestDatabaseUrl, getTestDB } from '@lobechat/database/test-utils';
import { asc, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  agentOperations,
  agents,
  agentSkills,
  aiProviders,
  messagePlugins,
  messages,
  threads,
  topics,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AiAgentService } from '@/server/services/aiAgent';
import { listFollowUps, queueFollowUp } from '@/server/services/aiAgent/steerQueue/followUps';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { MessageService } from '@/server/services/message';
import { redisService } from '@/server/services/redis';
import type * as SkillAuthoring from '@/server/services/skillRegistry/skillAuthoring';

import { openVendor, type Reply } from './vendor.testHelper';
import { openWorker } from './worker.testHelper';

const { atWork, database } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  // The queue of messages for a run at work is kept there.
  process.env.REDIS_URL = process.env.LOOP_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `flow-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return {
    /** Waits in the middle of the tools that read the skills. */
    atWork: { current: undefined as ((api: string) => Promise<void>) | undefined },
    database: { current: undefined as unknown },
  };
});
vi.mock('@/server/services/skillRegistry/skillAuthoring', async (original) => {
  const module = await original<typeof SkillAuthoring>();
  return {
    ...module,
    createSkillAuthoringService: (
      ...args: Parameters<typeof module.createSkillAuthoringService>
    ) => {
      const service = module.createSkillAuthoringService(...args);
      return {
        ...service,
        getSkill: async (params: Parameters<typeof service.getSkill>[0]) => {
          await atWork.current?.('getSkill');
          return service.getSkill(params);
        },
        listSkills: async (params: Parameters<typeof service.listSkills>[0]) => {
          await atWork.current?.('listSkills');
          return service.listSkills(params);
        },
      };
    },
  };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));

const { LOOP_INTEROP_GO_DIR: directory, LOOP_INTEROP_REDIS_URL: redisUrl } = process.env;
const userId = 'user_flow';
const agentId = 'agt_flow';
const topicId = 'tpc_flow';
const now = new Date('2026-03-04T05:06:07Z');
type Engine = 'go-v1' | 'legacy';

/** What a scenario does with a run that is under way. */
interface Stage {
  db: LobeChatDatabase;
  engine: Engine;
  /** Lets an hour pass, after which nobody keeps what earlier requests added to the context. */
  hourLater: () => Promise<void>;
  /** Moves the conversation to the engine that is played. */
  moveTopic: () => Promise<void>;
  /** Keeps what is stored at this moment for the comparison. */
  note: () => Promise<void>;
  operationId: string;
  /** Sends another request of the user, such as a decision. */
  send: (params: Partial<InternalExecAgentParams>) => Promise<string>;
  service: AiAgentService;
  /** Waits for a status of the newest run. */
  until: (...statuses: string[]) => Promise<void>;
  vendorAsked: (times: number) => Promise<void>;
  waitingCalls: () => Promise<{ batchId: string; messageId: string; toolCallId: string }[]>;
}
interface Scenario {
  act?: (stage: Stage) => Promise<unknown>;
  agent?: Partial<typeof agents.$inferInsert>;
  /** The conversation starts on the previous engine, whichever is played. */
  before?: true;
  end?: string;
  /** Adds rows to the conversation before the message is sent. */
  prepare?: (db: LobeChatDatabase) => Promise<unknown>;
  replies: Reply[];
  send?: Partial<InternalExecAgentParams>;
}

describe.skipIf(!directory || !redisUrl)('whole runs of both engines', () => {
  let db: LobeChatDatabase;
  let played = 0;
  let redis: Redis;
  let vendor: Awaited<ReturnType<typeof openVendor>>;
  let worker: Awaited<ReturnType<typeof openWorker>>;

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

  afterAll(() => {
    worker?.close();
    vendor?.close();
    redis?.disconnect();
  });

  const operations = () =>
    db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.userId, userId))
      .orderBy(asc(agentOperations.createdAt));

  const rowsOf = () =>
    db
      .select()
      .from(messages)
      .where(eq(messages.topicId, topicId))
      .orderBy(asc(messages.createdAt), asc(messages.id));

  /** The rows of the conversation, without what differs between any two runs. */
  const stored = async () => {
    const rows = await rowsOf();
    const plugins = await db.select().from(messagePlugins).where(eq(messagePlugins.userId, userId));
    // Tools that run at once finish in any order.
    const callOf = (id: string) => plugins.find((plugin) => plugin.id === id)?.toolCallId ?? '';
    for (let start = 0; start < rows.length; start++) {
      let end = start;
      while (rows[end]?.role === 'tool' && rows[end].parentId === rows[start].parentId) end++;
      if (end - start < 2) continue;
      const together = rows.slice(start, end);
      rows.splice(
        start,
        together.length,
        ...together.sort((a, b) => callOf(a.id).localeCompare(callOf(b.id))),
      );
      start = end - 1;
    }
    const runs = await operations();
    const names = new Map<string, string>();
    // One run of the Go engine goes on where the previous engine started another.
    for (const { id, threadId } of runs) names.set(id, threadId ? 'child' : 'op');
    const branches = await db.select().from(threads).where(eq(threads.userId, userId));
    branches.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const [index, { id }] of branches.entries()) names.set(id, `thread#${index}`);
    // Rows of one instant have no order, so they are told apart by what they are.
    for (const role of ['user', 'assistant', 'tool'])
      for (const [index, { id }] of rows.filter((row) => row.role === role).entries())
        names.set(id, `${role}#${index}`);
    const text = JSON.stringify({
      messages: rows.map((row) => {
        const { content, error, model, parentId, provider, reasoning, role, tools, usage } = row;
        const plugin = plugins.find(({ id }) => id === row.id);
        return {
          content,
          error,
          id: row.id,
          model,
          parentId,
          plugin: plugin && {
            apiName: plugin.apiName,
            arguments: plugin.arguments,
            error: plugin.error,
            identifier: plugin.identifier,
            intervention: plugin.intervention,
            state: plugin.state,
            toolCallId: plugin.toolCallId,
          },
          provider,
          reasoning,
          role,
          steer: (row.metadata as { steer?: boolean } | null)?.steer,
          threadId: row.threadId,
          tools,
          usage: usage && { ...usage, duration: 0, latency: 0, tps: 0, ttft: 0 },
        };
      }),
      runs: [runs.filter(({ threadId }) => !threadId), runs.filter(({ threadId }) => threadId)]
        .filter((some) => some.length > 0)
        .map((some) => ({
          completionReason: some.at(-1)!.completionReason,
          error: some.at(-1)!.error,
          llmCalls: some.reduce((sum, run) => sum + (run.llmCalls ?? 0), 0),
          status: some.at(-1)!.status,
          stepCount: some.reduce((sum, run) => sum + (run.stepCount ?? 0), 0),
          toolCalls: some.reduce((sum, run) => sum + (run.toolCalls ?? 0), 0),
        })),
      threads: branches.map(({ sourceMessageId, status, title, type }) => ({
        sourceMessageId,
        status,
        title,
        type,
      })),
    });
    let out = text;
    for (const [id, name] of names) out = out.replaceAll(id, name);
    return JSON.parse(out.replaceAll(/legacy_\w+/g, 'resolution')) as unknown;
  };

  const play = async (scenario: Scenario, engine: Engine) => {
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
    vendor.plan(scenario.replies);

    const service = new AiAgentService(db, userId);
    const send = async (params: Partial<InternalExecAgentParams>) => {
      const result = await service.execAgent({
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
    const operationId = await send({
      clientIds: {
        assistantMessageId: `msg_answer_${++played}`,
        userMessageId: `msg_question_${played}`,
      },
      prompt: 'What can you do?',
      userInterventionConfig: { approvalMode: 'headless' },
      ...scenario.send,
    });
    expect(operationId.startsWith('op_go_')).toBe(engine === 'go-v1' && !scenario.before);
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
        const kept = await redis.keys(`loop:context:*:${userId}:*`);
        const [run] = (await operations()).slice(-1);
        if (run.id.startsWith('op_go_')) expect(kept).not.toHaveLength(0);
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
      send,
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
    return {
      requests: vendor.requests.map(({ body, path }) => ({
        body: names
          .reduce((text, [id, name]) => text.replaceAll(id, name), body)
          // A message that waits is dated by when it was queued.
          .replaceAll(/sent_at time=\\"(?!2026-03-04)[^"]+"/g, 'sent_at time=\\"later\\"'),
        path,
      })),
      stored: [...noted, await stored()],
    };
  };

  const compare = async (scenario: () => Scenario) => {
    const expected = await play(scenario(), 'legacy');
    worker.log.length = 0;
    const actual = await play(scenario(), 'go-v1').catch((error) => {
      throw new Error(`${error}\n${worker.log.join('')}`);
    });
    if (process.env.LOOP_INTEROP_DUMP)
      writeFileSync(
        join(
          process.env.LOOP_INTEROP_DUMP,
          `${expect.getState().currentTestName}.json`.replaceAll(/[^\w.]+/g, '-'),
        ),
        JSON.stringify({ actual, expected, log: worker.log.join('') }, null, 1),
      );
    expect(actual.requests).toEqual(expected.requests);
    expect(actual.stored).toEqual(expected.stored);
  };

  const look = (id: string) => ({ args: {}, id, name: 'builtin-skills____listSkills' });
  const asking = {
    userInterventionConfig: { allowList: [], approvalMode: 'allow-list' as const },
  };
  type Config = InternalExecAgentParams['userInterventionConfig'];
  const scope = { threadId: null, topicId, userId };
  /** Sends a message while a run is at work or waits. */
  const queue = async (
    prompt: string,
    followUpMode: 'queue' | 'steer' = 'steer',
    userInterventionConfig: Config = { approvalMode: 'headless' },
  ) => {
    const id = `follow_${++played}`;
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
  const waiting = ['waiting_for_human'];
  const ask = (id: string) => ({
    args: {
      questions: [
        {
          header: 'Color',
          multiSelect: false,
          options: ['red', 'blue'].map((label) => ({ description: label, label })),
          question: 'Which color?',
        },
      ],
    },
    id,
    name: 'lobe-agent____askUserQuestion',
  });

  describe('decisions', { timeout: 120_000 }, () => {
    for (const decision of ['approved', 'rejected_continue', 'rejected'] as const)
      it(decision, async () => {
        await compare(() => ({
          act: async ({ note, send, until, waitingCalls }) => {
            await until(...waiting);
            await note();
            const [{ messageId, toolCallId }] = await waitingCalls();
            await send({
              parentMessageId: messageId,
              resumeApproval: {
                decision,
                parentMessageId: messageId,
                rejectionReason: decision === 'approved' ? undefined : 'Not this one',
                toolCallId,
              },
              ...asking,
            });
          },
          replies: [{ calls: [look('call_1')], text: 'Let me look.' }, { text: 'I can write.' }],
          send: asking,
        }));
      });

    it('answers a batch at once', async () => {
      await compare(() => ({
        act: async ({ note, send, until, waitingCalls }) => {
          await until(...waiting);
          await note();
          const calls = await waitingCalls();
          expect(calls).toHaveLength(2);
          await send({
            parentMessageId: calls[0].messageId,
            resumeApprovals: calls.map(({ messageId, toolCallId }) => ({
              decision: toolCallId === 'call_1' ? 'approved' : 'rejected_continue',
              parentMessageId: messageId,
              toolCallId,
            })),
            ...asking,
          });
        },
        replies: [{ calls: [look('call_1'), look('call_2')] }, { text: 'I can write.' }],
        send: asking,
      }));
    });

    type Change = Partial<typeof agents.$inferInsert>;
    /** Approves the only call there is, after the agent changed. */
    const approve = async (
      { db, send, until, waitingCalls }: Stage,
      change?: Change,
      params: Partial<InternalExecAgentParams> = asking,
    ) => {
      await until(...waiting);
      if (change) await db.update(agents).set(change).where(eq(agents.id, agentId));
      const [{ messageId, toolCallId }] = await waitingCalls();
      await send({
        parentMessageId: messageId,
        resumeApproval: { decision: 'approved', parentMessageId: messageId, toolCallId },
        ...params,
      });
    };
    const meanwhile: Record<string, Change> = {
      'got another model': { model: 'gpt-4.1-mini' },
      'was renamed and got another tool': { plugins: ['builtin-calculator'], title: 'Renamed' },
      'was told something else': { systemRole: 'You answer in two sentences.' },
    };
    for (const [what, change] of Object.entries(meanwhile))
      it(`approves after the agent ${what}`, async () => {
        await compare(() => ({
          act: (stage) => approve(stage, change),
          replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }],
          send: asking,
        }));
      });

    // The previous engine started a run that knew nothing of these.
    const chosen: Record<string, Partial<InternalExecAgentParams>> = {
      'a model': { model: 'gpt-4.1-mini', provider: 'openai' },
      'instructions': { instructions: 'Mention the weather.' },
      'tools': { additionalPluginIds: ['builtin-calculator'], selectedToolIds: ['lobe-creds'] },
    };
    for (const [what, first] of Object.entries(chosen))
      it(`forgets ${what} the first message chose`, async () => {
        await compare(() => ({
          act: (stage) => approve(stage),
          replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }],
          send: { ...asking, ...first },
        }));
      });

    it('approves twice, and the agent changes each time', async () => {
      await compare(() => ({
        act: async (stage) => {
          await approve(stage, { systemRole: 'You answer in two sentences.' });
          await stage.vendorAsked(2);
          await approve(stage, { model: 'gpt-4.1-mini', plugins: ['builtin-calculator'] });
        },
        replies: [
          {
            calls: [
              {
                args: { identifiers: ['lobe-creds'] },
                id: 'call_1',
                name: 'lobe-activator____activateTools',
              },
            ],
          },
          { calls: [look('call_2')] },
          { text: 'I can write.' },
        ],
        send: asking,
      }));
    });

    it('approves after a tool that was activated is turned off', async () => {
      await compare(() => ({
        act: async (stage) => {
          await approve(stage);
          await stage.vendorAsked(2);
          await approve(stage, {
            plugins: [{ identifier: 'lobe-creds', mode: 'disabled' }] as never,
          });
        },
        replies: [
          {
            calls: [
              {
                args: { identifiers: ['lobe-creds'] },
                id: 'call_1',
                name: 'lobe-activator____activateTools',
              },
            ],
          },
          { calls: [look('call_2')] },
          { text: 'I can write.' },
        ],
        send: asking,
      }));
    });
  });

  describe('questions', { timeout: 120_000 }, () => {
    for (const outcome of ['submitted', 'skipped'] as const)
      it(outcome, async () => {
        await compare(() => ({
          act: async ({ db, note, send, until, waitingCalls }) => {
            await until(...waiting);
            await note();
            await db
              .update(agents)
              .set({ plugins: ['builtin-calculator'], title: 'Renamed' })
              .where(eq(agents.id, agentId));
            const [{ messageId, toolCallId }] = await waitingCalls();
            await send({
              parentMessageId: messageId,
              resumeToolResult: {
                content: outcome === 'submitted' ? 'User submitted: blue' : 'User skipped.',
                outcome,
                parentMessageId: messageId,
                pluginState: outcome === 'submitted' ? { askUserAnswers: { color: 'blue' } } : {},
                rejectionReason: outcome === 'skipped' ? 'no idea' : undefined,
                toolCallId,
              },
            });
          },
          replies: [
            {
              calls: [
                {
                  args: { identifiers: ['lobe-agent'] },
                  id: 'call_0',
                  name: 'lobe-activator____activateTools',
                },
              ],
            },
            { calls: [ask('call_1')] },
            { text: 'I can write.' },
          ],
          // Nothing but this tool asks in this mode.
          send: { userInterventionConfig: { approvalMode: 'auto-run' } },
        }));
      });
  });

  describe('answers', { timeout: 120_000 }, () => {
    it('asks again after the vendor failed', async () => {
      await compare(() => ({
        replies: [{ status: 503, text: 'Overloaded' }, { text: 'I can write.' }],
      }));
    });

    it('asks again after an answer broke off', async () => {
      await compare(() => ({
        replies: [{ cut: 1, text: 'I can' }, { text: 'I can write.' }],
      }));
    });

    it('ends with the error of a vendor that refuses', async () => {
      await compare(() => ({
        end: 'error',
        replies: Array.from({ length: 12 }, () => ({ status: 400, text: 'Bad request' })),
      }));
    });

    it('ends when the vendor keeps failing', async () => {
      await compare(() => ({
        end: 'error',
        replies: Array.from({ length: 60 }, () => ({ status: 503, text: 'Overloaded' })),
      }));
    });

    it('goes on in the next turn', async () => {
      await compare(() => ({
        act: async ({ send, until }) => {
          await until('done');
          await send({
            clientIds: {
              assistantMessageId: `msg_answer_${++played}`,
              userMessageId: `msg_question_${played}`,
            },
            prompt: 'And now?',
            userInterventionConfig: { approvalMode: 'headless' },
          });
        },
        replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }, { text: 'Nothing.' }],
      }));
    });

    const todos = (id: string, name: string, args: unknown) => ({
      calls: [{ args, id, name: `lobe-agent____${name}` }],
    });
    /** Three turns, between which the skills and the todos change. */
    const later = (between: (stage: Stage) => Promise<void>): Scenario => ({
      act: async (stage) => {
        for (const prompt of ['And now?', 'And then?']) {
          await stage.until('done');
          await stage.db.insert(agentSkills).values({
            content: 'Slowly.',
            description: `How to answer ${prompt}`,
            identifier: `skill-${prompt.length}`,
            manifest: { description: `How to answer ${prompt}`, name: prompt } as never,
            name: `skill-${prompt.length}`,
            source: 'user',
            userId,
          });
          await between(stage);
          await stage.send({
            clientIds: {
              assistantMessageId: `msg_answer_${++played}`,
              userMessageId: `msg_question_${played}`,
            },
            prompt,
            userInterventionConfig: { approvalMode: 'headless' },
          });
        }
      },
      replies: [
        todos('call_1', 'createTodos', { adds: ['Read', 'Write'] }),
        { calls: [look('call_2')] },
        { text: 'I can write.' },
        todos('call_3', 'updateTodos', { operations: [{ index: 0, type: 'complete' }] }),
        { text: 'One is done.' },
        { text: 'Nothing.' },
      ],
    });

    it('goes on with other skills and todos', async () => {
      await compare(() => later(async () => {}));
    });

    it('goes on an hour later', async () => {
      await compare(() => later(({ hourLater }) => hourLater()));
    });

    it('goes on after a turn of the previous engine', async () => {
      await compare(() => ({ ...later(({ moveTopic }) => moveTopic()), before: true }));
    });

    it('goes on an hour after a turn of the previous engine', async () => {
      await compare(() => ({
        ...later(async ({ hourLater, moveTopic }) => {
          await hourLater();
          await moveTopic();
        }),
        before: true,
      }));
    });

    it('runs several tools, some of which nobody knows', async () => {
      await compare(() => ({
        replies: [
          {
            calls: [
              look('call_1'),
              { args: {}, id: 'call_2', name: 'nothing____here' },
              { args: { name: 'x' }, id: 'call_3', name: 'builtin-skills____getSkill' },
            ],
          },
          { calls: [look('call_4')], text: 'Once more.' },
          { text: 'I can write.' },
        ],
      }));
    });

    it('goes on after the user compacted the conversation', async () => {
      await compare(() => ({
        act: async ({ db, engine, send, until }) => {
          await until('done');
          const rows = await db.select().from(messages).where(eq(messages.topicId, topicId));
          const service = new MessageService(db, userId);
          const { messageGroupId } = await service.createCompressionGroup(
            topicId,
            rows.map(({ id }) => id),
            { agentId, requireIdleBranch: engine === 'go-v1', topicId },
          );
          await service.finalizeCompression(messageGroupId, 'They talked about skills.', {
            agentId,
            topicId,
          });
          await send({
            clientIds: {
              assistantMessageId: `msg_answer_${++played}`,
              userMessageId: `msg_question_${played}`,
            },
            prompt: 'And now?',
            userInterventionConfig: { approvalMode: 'headless' },
          });
        },
        replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }, { text: 'Nothing.' }],
      }));
    });

    it('summarizes a long conversation', async () => {
      await compare(() => ({
        prepare: async (db) => {
          const at = (seconds: number) => ({
            agentId,
            createdAt: new Date(now.getTime() - 600_000 + seconds * 1000),
            topicId,
            updatedAt: new Date(now.getTime() - 600_000 + seconds * 1000),
            userId,
          });
          for (let index = 0; index < 12; index++)
            await db.insert(messages).values({
              ...at(index),
              content: `Part ${index}. ${'Some words that fill the window. '.repeat(1500)}`,
              id: `msg_old_${played}_${index}`,
              parentId: index ? `msg_old_${played}_${index - 1}` : null,
              role: index % 2 ? 'assistant' : 'user',
            });
        },
        replies: [{ text: 'They talked about words.' }, { text: 'I can write.' }],
      }));
    });
  });

  describe('messages for a run at work', { timeout: 120_000 }, () => {
    for (const mode of ['steer', 'queue'] as const)
      for (const moment of ['before a tool', 'during the last answer'] as const)
        it(`${mode} ${moment}`, async () => {
          await compare(() => {
            const { promise, resolve } = Promise.withResolvers<void>();
            const first = moment === 'before a tool' ? { calls: [look('call_1')] } : {};
            return {
              act: async ({ vendorAsked }) => {
                await vendorAsked(1);
                await queue('Be brief.', mode);
                resolve();
                await vendorAsked(moment === 'before a tool' && mode === 'queue' ? 3 : 2);
              },
              replies: [
                { hold: promise, text: 'Let me see.', ...first },
                { text: 'I can write.' },
                { text: 'Words.' },
              ],
            };
          });
        });
  });

  describe('messages for a run that waits', { timeout: 180_000 }, () => {
    const approvalMode = 'allow-list' as const;
    const some: Config = { allowList: ['builtin-skills/getSkill'], approvalMode };
    const always: Config = {
      ...some,
      allowList: [...some.allowList!, 'builtin-skills/listSkills'],
    };
    const read = (id: string) => ({
      args: { name: 'x' },
      id,
      name: 'builtin-skills____getSkill',
    });
    const headless: Config = { approvalMode: 'headless' };
    const autoRun: Config = { approvalMode: 'auto-run' };
    type Message = [prompt: string, mode?: 'queue' | 'steer', config?: Config];
    type Decide = (stage: Stage) => Promise<unknown>;
    const decide =
      (decision: 'approved' | 'rejected' | 'rejected_continue', config = some): Decide =>
      async ({ send, waitingCalls }) => {
        const [{ messageId: parentMessageId, toolCallId }] = await waitingCalls();
        await send({
          parentMessageId,
          resumeApproval: { decision, parentMessageId, toolCallId },
          userInterventionConfig: config,
        });
      };
    const answer: Decide = async ({ send, waitingCalls }) => {
      const [{ messageId: parentMessageId, toolCallId }] = await waitingCalls();
      await send({
        parentMessageId,
        resumeToolResult: {
          content: 'User submitted: blue',
          outcome: 'submitted',
          parentMessageId,
          pluginState: { askUserAnswers: { color: 'blue' } },
          toolCallId,
        },
        userInterventionConfig: autoRun,
      });
    };
    const stop: Decide = async ({ operationId, service, waitingCalls }) => {
      const calls = await waitingCalls();
      await service.stopPendingApproval({
        batchId: calls[0].batchId,
        operationId,
        toolMessageIds: calls.map(({ messageId }) => messageId),
        topicId,
      });
    };
    const left = async () => (await listFollowUps({ db }, scope)).map(({ prompt }) => prompt);
    /** Every message was answered. */
    const answered = (sent: Message[]) =>
      vi.waitFor(
        async () => {
          const rows = await rowsOf();
          const said = rows.filter(({ role }) => role === 'user').map(({ content }) => content);
          for (const [prompt] of sent) expect(said.join()).toContain(prompt);
          const { content, role } = rows.at(-1)!;
          expect(role === 'assistant' && content !== '...').toBe(true);
          for (const { status } of await operations()) expect(status).toBe('done');
        },
        { interval: 200, timeout: 60_000 },
      );
    const pause = () => new Promise((resolve) => setTimeout(resolve, 1000));
    /** Holds the next tool that needs no approval until it is let go. */
    const holdTool = () => {
      const begun = Promise.withResolvers<void>();
      const { promise, resolve } = Promise.withResolvers<void>();
      atWork.current = async (api) => {
        if (api !== 'getSkill') return;
        atWork.current = undefined;
        begun.resolve();
        await promise;
      };
      return { begun: begun.promise, letGo: resolve };
    };

    interface Case {
      /** Sent while the next tool after the decision runs. */
      after?: Message;
      before: Message[];
      /** An approval, if nothing is said. */
      decide?: Decide;
      /** The messages come while a tool still runs, before the run waits. */
      early?: true;
      end?: 'interrupted';
      question?: true;
      /** The messages stay in the queue. */
      stays?: true;
    }
    const brief: Message = ['Be brief.', 'steer', some];
    const kind: Message = ['And kind.', 'steer', some];
    const cli: Message = ['Be brief.', 'steer', headless];
    const question = { decide: answer, question: true } as const;
    const stopped: Case = { before: [brief], decide: stop, end: 'interrupted', stays: true };
    const cases: Record<string, Case> = {
      'approve': { before: [brief, kind] },
      'approve, sent early': { before: [brief], early: true },
      'approve, for the queue': {
        before: [['Be brief.', 'queue', some]],
      },
      'approve, with other settings': { before: [cli] },
      'reject, sent early': { before: [brief], decide: decide('rejected'), early: true },
      'reject and go on': { before: [brief], decide: decide('rejected_continue') },
      'answer': { before: [['Be brief.', 'steer', autoRun]], ...question },
      'answer, sent early': { before: [['Be brief.', 'steer', autoRun]], ...question, early: true },
      'stop': stopped,
      'stop, sent early': { ...stopped, early: true },
      'another one later': { after: kind, before: [brief] },
      'one with other settings later': {
        after: ['And kind.', 'steer', headless],
        before: [brief],
      },
      'one later behind one with other settings': {
        after: kind,
        before: [cli],
      },
      'one for the queue later': {
        after: ['And kind.', 'queue', some],
        before: [brief],
      },
      'one with the settings of the decision': {
        after: ['And kind.', 'steer', always],
        before: [],
        decide: decide('approved', always),
      },
      'one with the settings from before the decision': {
        after: kind,
        before: [],
        decide: decide('approved', always),
      },
    };
    for (const [name, one] of Object.entries(cases))
      it(name, async () => {
        await compare(() => {
          const first = holdTool();
          return {
            act: async (stage) => {
              const sendAll = async () => {
                for (const message of one.before) await queue(...message);
              };
              await first.begun;
              if (one.early) await sendAll();
              first.letGo();
              await stage.until(...waiting);
              if (!one.early) await sendAll();
              await pause();
              expect(await left()).toEqual(one.before.map(([prompt]) => prompt));
              await stage.note();
              const second = one.after && holdTool();
              await (one.decide ?? decide('approved'))(stage);
              if (second) {
                await second.begun;
                await queue(...one.after!);
                second.letGo();
              }
              if (!one.stays) return answered([...one.before, ...(one.after ? [one.after] : [])]);
              await pause();
              expect(await left()).toEqual(one.before.map(([prompt]) => prompt));
            },
            end: one.end,
            replies: [
              ...(one.question
                ? [
                    {
                      calls: [
                        {
                          args: { identifiers: ['lobe-agent'] },
                          id: 'call_0',
                          name: 'lobe-activator____activateTools',
                        },
                      ],
                    },
                  ]
                : []),
              {
                calls: [read('call_1'), one.question ? ask('call_2') : look('call_2')],
              },
              { calls: [read('call_3')], text: 'First.' },
              { text: 'Second.' },
              { text: 'Third.' },
              { text: 'Fourth.' },
            ],
            send: { userInterventionConfig: one.question ? autoRun : some },
          };
        });
      });
  });

  describe('limits', { timeout: 120_000 }, () => {
    it('ends at the most steps', async () => {
      await compare(() => ({
        replies: Array.from({ length: 6 }, (_, index) => ({
          calls: [look(`call_${index}`)],
          text: `Step ${index}`,
        })),
        send: { maxSteps: 3 },
      }));
    });

    it('stops a model that repeats itself', async () => {
      await compare(() => ({
        replies: Array.from({ length: 14 }, (_, index) => ({ calls: [look(`call_${index}`)] })),
      }));
    });

    it('stops a model that only calls what nobody knows', async () => {
      await compare(() => ({
        replies: Array.from({ length: 6 }, (_, index) => ({
          calls: [{ args: {}, id: `call_${index}`, name: 'nothing____here' }],
        })),
      }));
    });
  });

  describe('sub-agents', { timeout: 120_000 }, () => {
    const activate = {
      calls: [
        {
          args: { identifiers: ['lobe-agent'] },
          id: 'call_0',
          name: 'lobe-activator____activateTools',
        },
      ],
    };
    const dispatch = (args = {}) => ({
      calls: [
        {
          args: { description: 'Look', instruction: 'Look it up.', ...args },
          id: 'call_1',
          name: 'lobe-agent____callSubAgent',
        },
      ],
    });
    it('waits for one', async () => {
      await compare(() => ({
        replies: [
          activate,
          dispatch(),
          { calls: [look('call_2')] },
          { text: 'It says words.' },
          { text: 'I can write.' },
        ],
      }));
    });

    // The previous engine left the row waiting and the sub-agent at work.
    it('stops with one at work', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const flow = await play(
        {
          act: async ({ operationId, service, until, vendorAsked }) => {
            await vendorAsked(3);
            await new Promise((done) => setTimeout(done, 1000));
            await service.interruptTask({ operationId, topicId });
            await until('interrupted');
            await vi.waitFor(
              async () =>
                expect((await operations()).map(({ status }) => status)).toEqual([
                  'interrupted',
                  'interrupted',
                ]),
              { interval: 100, timeout: 30_000 },
            );
            resolve();
          },
          end: 'interrupted',
          replies: [activate, dispatch(), { hold: promise, text: 'It says' }],
        },
        'go-v1',
      );
      expect(flow.requests).toHaveLength(3);
      expect(flow.stored.at(-1)).toMatchObject({ threads: [{ status: 'cancel' }] });
    });
  });

  describe('control', { timeout: 120_000 }, () => {
    it('stops an answer that is being written', async () => {
      await compare(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        return {
          act: async ({ operationId, service, until, vendorAsked }) => {
            await vendorAsked(1);
            await new Promise((done) => setTimeout(done, 1000));
            await service.interruptTask({ operationId, topicId });
            await until('interrupted');
            resolve();
          },
          end: 'interrupted',
          replies: [{ hold: promise, text: 'I can write.' }],
        };
      });
    });

    it('stops a tool at work', async () => {
      await compare(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        const begun = Promise.withResolvers<void>();
        atWork.current = async () => {
          begun.resolve();
          await promise;
        };
        return {
          act: async ({ operationId, service, until }) => {
            await begun.promise;
            await service.interruptTask({ operationId, topicId });
            await until('interrupted');
            resolve();
            atWork.current = undefined;
          },
          end: 'interrupted',
          replies: [{ calls: [look('call_1')], text: 'Let me look.' }],
        };
      });
    });

    it('stops a run that waits for a decision', async () => {
      await compare(() => ({
        act: async ({ note, operationId, service, until, waitingCalls }) => {
          await until(...waiting);
          await note();
          const calls = await waitingCalls();
          await service.stopPendingApproval({
            batchId: calls[0].batchId,
            operationId,
            toolMessageIds: calls.map(({ messageId }) => messageId),
            topicId,
          });
        },
        end: 'interrupted',
        replies: [{ calls: [look('call_1')] }],
        send: asking,
      }));
    });

    it('goes on after a worker was killed', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const flow = await play(
        {
          act: async ({ vendorAsked }) => {
            await vendorAsked(2);
            await worker.replaceEngine();
            await vendorAsked(3);
            resolve();
          },
          replies: [{ calls: [look('call_1')] }, { hold: promise }, { text: 'I can write.' }],
        },
        'go-v1',
      );
      expect(flow.requests).toHaveLength(3);
      expect(flow.requests[2]).toEqual(flow.requests[1]);
      const [{ messages: rows }] = flow.stored as {
        messages: { content: string; role: string }[];
      }[];
      expect(rows.map(({ content, role }) => [role, content])).toEqual([
        ['user', 'What can you do?'],
        ['assistant', ''],
        ['tool', expect.not.stringContaining('rejected')],
        ['assistant', 'I can write.'],
      ]);
    });
  });
});
