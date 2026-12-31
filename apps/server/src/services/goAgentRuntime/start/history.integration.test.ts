// @vitest-environment node
/**
 * Plays runs that read their history again while others write to the same
 * conversation, and runs with a prompt that is not stored, on the previous
 * engine and on the Go engine.
 *
 * The scenarios are those of runBranchHistory.integration.test.ts and
 * ephemeralPrompt*.integration.test.ts, which say what the previous engine has
 * to do. Here both engines have to do the same, down to the last byte.
 *
 * Runs like parity.integration.test.ts.
 */
import { isGoOperation } from '@lobechat/const/operationId';
import type * as ModelRuntimeModule from '@lobechat/model-runtime';
import { and, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { agents, messageGroups, messagePlugins, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type * as SubAgentRunsModule from '@/server/services/aiAgent/subAgentRuns';
import { ToolExecutionService } from '@/server/services/toolExecution';

import {
  agentId,
  leadGroup,
  operationsOf,
  rowsOf,
  type Scenario,
  type Stage,
  topicId,
  userId,
} from './flow.testHelper';
import { openPlayers, type Players } from './players.testHelper';
import { runShare } from './share.testHelper';
import type { Reply } from './vendor.testHelper';

const { database, model, startsFirst } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  // The queue of messages for a run at work is kept there.
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `history-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return {
    database: { current: undefined as unknown },
    /** A smaller window makes a run summarize its history. */
    model: {
      contextWindowTokens: undefined as number | undefined,
      /** Has the smaller window by itself. Otherwise every model has it. */
      id: undefined as string | undefined,
    },
    /** Members start side by side, and are listed by who came first. */
    startsFirst: vi.fn(async (_agentId: string) => {}),
  };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));
vi.mock('@lobechat/model-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof ModelRuntimeModule>();
  return {
    ...actual,
    getModelPropertyWithFallback: async (...args: [string, never, string?]) =>
      (args[1] === 'contextWindowTokens' &&
        args[0] === (model.id ?? args[0]) &&
        model.contextWindowTokens) ||
      actual.getModelPropertyWithFallback(...args),
  };
});

vi.mock('@/server/services/aiAgent/subAgentRuns', async (importOriginal) => {
  const actual = await importOriginal<typeof SubAgentRunsModule>();
  const execAgentMember: typeof actual.execAgentMember = async (deps, params, ...rest) => {
    await startsFirst(params.agentId);
    return actual.execAgentMember(deps, params, ...rest);
  };
  return { ...actual, execAgentMember };
});

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;

const groupId = 'cg_flow';
const alphaId = 'agt_flow_alpha';
const betaId = 'agt_flow_beta';
type Speaker = 'ALPHA' | 'BETA' | 'CHILD' | 'SUPERVISOR';
/** Whose request it is. One for a summary knows the agent or not. */
const speakerOf = (body: string) => {
  const { input, messages: asked = input } = JSON.parse(body);
  const isAsked = (text: string) => (message: { role: string }) =>
    message.role === 'user' && JSON.stringify(message).includes(text);
  if (isAsked('[Context compression]')(asked.at(-1))) return 'summary';
  if (asked.some(isAsked('Child task'))) return 'CHILD';
  return ['SUPERVISOR', 'ALPHA', 'BETA'].find((name) => body.includes(`ROLE_${name}`)) ?? 'summary';
};

const search = (id: string, args = {}) => ({
  args: { query: id, ...args },
  id,
  name: 'lobe-web-browsing____search',
});
/** A call nobody may run unasked: the run waits until the user approves it. */
const guarded = (id: string) => search(id, { command: 'rm -rf /' });
const speak = (id: string, to: string) => ({
  args: { agentId: to, instruction: `INSTRUCTION do ${id}` },
  id,
  name: 'builtin-group-management____speak',
});
const words = (count: number) => Array.from({ length: count }, (_, i) => `w${i % 97}`).join(' ');

/** The conversation as a tree: every row is called by what it says, and says what it follows. */
const treeOf = async (db: LobeChatDatabase) => {
  const rows = await rowsOf(db);
  const plugins = await db.select().from(messagePlugins).where(eq(messagePlugins.userId, userId));
  const groups = await db.select().from(messageGroups).where(eq(messageGroups.userId, userId));
  const runs = await operationsOf(db);
  const nameOf = (id?: string | null) => {
    const row = rows.find((one) => one.id === id);
    return row && `${row.role} ${plugins.find((one) => one.id === id)?.toolCallId ?? row.content}`;
  };
  const speakers = new Map(runs.map(({ agentId: of, id }) => [id, of]));
  // One run of the Go engine goes on where the previous engine started another,
  // which marks its first answer again and only counts from there.
  const last = new Map(runs.map(({ agentId: of, status }) => [of, status]));
  return {
    messages: rows
      .map((row) => {
        const metadata = row.metadata as Record<string, unknown> | null;
        const plugin = plugins.find(({ id }) => id === row.id);
        const above = rows.find(({ id }) => id === row.parentId);
        const state = Object.entries(plugin?.state ?? {}).filter(
          ([key]) => !key.startsWith('total'),
        );
        return {
          agentId: row.agentId,
          content: row.content,
          error: row.error,
          group: groups.find(({ id }) => id === row.messageGroupId)?.content,
          name: nameOf(row.id)!,
          orchestrationRole:
            above?.agentId === row.agentId && above?.role === 'tool'
              ? undefined
              : metadata?.orchestrationRole,
          parent: nameOf(row.parentId),
          plugin: plugin && {
            intervention: plugin.intervention?.status,
            state: Object.fromEntries(state),
          },
          shown: metadata?.activeBranchIndex,
          steer: metadata?.steer,
          // Null says that it joined no run, which is not the same as not saying.
          steerRunOf:
            metadata?.steerOperationId === null
              ? null
              : speakers.get(metadata?.steerOperationId as string),
          targetId: row.targetId,
          tools: row.tools,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    runs: Object.fromEntries([...last].sort()),
    summaries: groups.map(({ content, type }) => ({ content, type })),
  };
};

/** What clicking the reply switcher stores. */
const show = async (db: LobeChatDatabase, content: string, activeBranchIndex: number) => {
  const row = (await rowsOf(db)).find((one) => one.content === content)!;
  await db
    .update(messages)
    .set({ metadata: { ...(row.metadata as object), activeBranchIndex } })
    .where(eq(messages.id, row.id));
};

describe.skipIf(!redisUrl)('the history a run reads, on both engines', () => {
  runShare();
  let db: LobeChatDatabase;
  let players: Players;
  /** What happens while the tool of this call is at work. */
  let duringTool: Record<string, () => Promise<unknown>>;
  let toolResult: Record<string, string>;
  let summaries: number;
  /**
   * Who asked the model, and so has read the conversation. That a run is there
   * does not say so: Go stores it before it reads, the previous engine after.
   */
  let readers: Set<string>;

  beforeAll(async () => {
    players = await openPlayers(database, redisUrl!, new Redis(redisUrl!));
    db = players.db;
  }, 300_000);
  afterAll(() => players?.close());

  beforeEach(() => {
    startsFirst.mockImplementation(async (id) => {
      // Alpha may have to summarize what it read before it asks anything else.
      if (id === betaId) await until(() => readers.has('ALPHA') || readers.has('summary'));
    });
    // Members really answer. Every other tool does at once.
    const { executeTool } = ToolExecutionService.prototype;
    vi.spyOn(ToolExecutionService.prototype, 'executeTool').mockImplementation(async function (
      this: ToolExecutionService,
      ...args
    ) {
      const [tool] = args;
      if (tool.identifier !== 'lobe-web-browsing') return executeTool.apply(this, args);
      await duringTool[tool.id]?.();
      return {
        content: toolResult[tool.id] ?? `result of ${tool.id}`,
        error: null,
        executionTime: 1,
        state: {},
        success: true,
      };
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    model.contextWindowTokens = model.id = undefined;
  });

  interface Play extends Omit<Scenario, 'replies'> {
    during?: Record<string, () => Promise<unknown>>;
    /** Beta starts late, so Alpha does not wait for it. */
    oneByOne?: boolean;
    /** What each one answers, in order. */
    script: Partial<Record<Speaker, Reply[]>>;
    toolResults?: Record<string, string>;
    window?: number;
  }
  /** Compares both engines, and checks how often each one was asked. */
  const compare = async (
    scenario: () => Play,
    asked: Partial<Record<string, number>>,
    options?: Parameters<Players['compare']>[1],
  ) => {
    const { onlyInPrevious, requests } = await players.compare(() => {
      const {
        agent,
        during = {},
        oneByOne,
        script,
        toolResults = {},
        window,
        ...rest
      } = scenario();
      readers = new Set();
      // Nobody gets an answer or a summary before both members have read, so neither
      // of them finds what the other one says.
      const sideBySide = script.ALPHA && script.BETA && !oneByOne;
      const held = (reply?: Reply): Reply | undefined =>
        reply && {
          ...reply,
          meanwhile: async () => {
            await until(() => readers.has('BETA'));
            await reply.meanwhile?.();
          },
        };
      duringTool = during;
      toolResult = toolResults;
      model.contextWindowTokens = window;
      summaries = 0;
      return {
        agent: {
          chatConfig: { searchMode: 'auto' },
          systemRole: script.SUPERVISOR ? 'ROLE_SUPERVISOR' : 'ROLE_ALPHA',
          ...agent,
        },
        replies: [],
        replyTo: (body) => {
          const speaker = speakerOf(body);
          readers.add(speaker);
          if (speaker === 'summary') summaries++;
          const reply =
            speaker === 'summary' ? { text: 'the summary' } : script[speaker as Speaker]?.shift();
          return sideBySide && speaker !== 'SUPERVISOR' ? held(reply) : reply;
        },
        speakerOf,
        ...rest,
      };
    }, options);
    const counts: Record<string, number> = {};
    for (const { body } of requests) counts[speakerOf(body)] = (counts[speakerOf(body)] ?? 0) + 1;
    expect(counts).toEqual(asked);
    return Object.assign(requests, { onlyInPrevious });
  };

  const until = (condition: () => Promise<unknown> | unknown) =>
    vi.waitFor(async () => expect(await condition()).toBeTruthy(), {
      interval: 20,
      timeout: 45_000,
    });
  const all = async (...statuses: string[]) =>
    (await operationsOf(db)).every(({ status }) => statuses.includes(status));
  const said = async (content: string) => (await rowsOf(db)).some((row) => row.content === content);
  const hasResult = async (callId: string) => {
    const calls = await db
      .select()
      .from(messagePlugins)
      .where(eq(messagePlugins.toolCallId, callId));
    return (await rowsOf(db)).some(({ content, id }) => content && calls.some((c) => c.id === id));
  };
  const approve = async ({ send, waitingCalls }: Stage, id: string, inGroup = false) => {
    const { messageId, toolCallId } = (await waitingCalls()).find((one) => one.toolCallId === id)!;
    return send({
      ...(inGroup && { appContext: { groupId, topicId } }),
      parentMessageId: messageId,
      resumeApproval: { decision: 'approved', parentMessageId: messageId, toolCallId },
      userInterventionConfig: { approvalMode: 'manual' },
    });
  };

  /** Somebody writes below this answer, and not to the run that is asked. */
  const toOthers = async (below: string, metadata: object, inGroup = false) => {
    const parent = (await rowsOf(db)).find(({ content }) => content === below)!;
    await new MessageModel(db, userId).create({
      content: 'NOT FOR YOU',
      metadata,
      parentId: parent.id,
      role: 'user',
      topicId,
      ...(inGroup ? { groupId } : { agentId }),
    } as never);
  };

  /**
   * The accepted difference: the previous engine reads the conversation again when
   * a run goes on after a decision or after its members, and finds what others
   * wrote meanwhile. In Go the turn goes on with what it has. Says which requests
   * of a speaker bring such a message in the previous engine only.
   */
  const rereadBy = (requests: Awaited<ReturnType<typeof compare>>, speaker: Speaker) => {
    for (const { message, request } of requests.onlyInPrevious) {
      expect(message).toMatchObject({ role: 'user' });
      expect(JSON.stringify(message)).toContain('NOT FOR YOU');
      expect(speakerOf(requests[request].body)).toBe(speaker);
    }
    return requests.flatMap(({ body }, index) =>
      speakerOf(body) === speaker
        ? [requests.onlyInPrevious.some(({ request }) => request === index)]
        : [],
    );
  };

  const inGroup = {
    act: () => until(async () => (await said('supervisor done')) && all('done')),
    prepare: async (db: LobeChatDatabase) => {
      await leadGroup(db, groupId, [alphaId, betaId]);
      for (const [id, title] of [
        [alphaId, 'ALPHA'],
        [betaId, 'BETA'],
      ])
        await db
          .update(agents)
          .set({
            chatConfig: { searchMode: 'auto' },
            systemRole: `ROLE_${title}`,
            title,
            // The model is told of the one that changed last first.
            updatedAt: new Date(id === alphaId ? '2026-03-02' : '2026-03-01'),
          })
          .where(and(eq(agents.id, id), eq(agents.userId, userId)));
    },
    read: treeOf,
    send: {
      appContext: { groupId, orchestrationRole: 'supervisor', topicId },
      prompt: 'question',
    } as Scenario['send'],
  };
  const bothSpeak = [
    { calls: [speak('s1', alphaId), speak('s2', betaId)], text: 'please speak' },
    { text: 'supervisor done' },
  ];

  describe('members of a group that answer at the same time', { timeout: 270_000 }, () => {
    const threeSteps = () => ({
      ALPHA: [
        { calls: [search('a1')], text: 'alpha one' },
        { calls: [search('a2'), search('a2b')], text: 'alpha two' },
        { calls: [search('a3'), search('a3b')], text: 'alpha three' },
        { text: 'alpha done' },
      ],
      BETA: [
        { calls: [search('b1'), search('b1b')], text: 'beta one' },
        { calls: [search('b2'), search('b2b')], text: 'beta two' },
        { text: 'beta done' },
      ],
      SUPERVISOR: [...bothSpeak],
    });

    it.each([undefined, 0, 1, 2])('each keep to their own turn (reply %s shown)', async (index) => {
      await compare(
        () => {
          const started = new Set<string>();
          const start = (id: string, wait: () => Promise<unknown> | unknown) => async () => {
            started.add(id);
            await wait();
          };
          const select = async () => {
            if (index !== undefined) await show(db, 'please speak', index);
          };
          return {
            ...inGroup,
            // Each one reads while the other is in the middle of a step.
            during: {
              a1: start('a1', async () => {
                await until(() => started.has('b1'));
                await select();
              }),
              a2: start('a2', () => until(() => started.has('b2'))),
              a3: start('a3', () => {}),
              b1: start('b1', () => until(() => started.has('a1'))),
              b2: start('b2', () => until(() => started.has('a3'))),
            },
            script: threeSteps(),
          };
        },
        { ALPHA: 4, BETA: 3, SUPERVISOR: 2 },
      );
    });

    it('are both read by the next question', async () => {
      const requests = await compare(
        () => ({
          ...inGroup,
          act: async ({ send }) => {
            await inGroup.act();
            await send({ ...inGroup.send, prompt: 'And now?' });
          },
          script: {
            ALPHA: [{ text: 'alpha says' }],
            // The rows of the two do not depend on who is faster.
            BETA: [{ meanwhile: () => until(() => said('alpha says')), text: 'beta says' }],
            SUPERVISOR: [...bothSpeak, { text: 'supervisor again' }],
          },
        }),
        { ALPHA: 1, BETA: 1, SUPERVISOR: 3 },
      );
      for (const text of ['alpha says', 'beta says', 'supervisor done'])
        expect(requests.at(-1)!.body).toContain(text);
    });

    it('hear one that answered before they started', async () => {
      startsFirst.mockImplementation(async (id) => {
        if (id === betaId) await until(() => said('alpha says'));
      });
      const requests = await compare(
        () => ({
          ...inGroup,
          oneByOne: true,
          script: {
            ALPHA: [{ text: 'alpha says' }],
            BETA: [{ text: 'beta says' }],
            SUPERVISOR: [...bothSpeak],
          },
        }),
        { ALPHA: 1, BETA: 1, SUPERVISOR: 2 },
      );
      const heard = requests.map(({ body }) => [speakerOf(body), body.includes('alpha says')]);
      expect(heard).toContainEqual(['ALPHA', false]);
      expect(heard).toContainEqual(['BETA', true]);
    });

    // What is shown decides which of the answers side by side a summary covers.
    describe.each([undefined, 0, 1])('and summarize (reply %s shown)', (index) => {
      it.each(['one of them', 'both'])('%s', async (who) => {
        await compare(
          () => {
            const started = new Set<string>();
            const start = (id: string, wait: () => Promise<unknown> | unknown) => async () => {
              started.add(id);
              await wait();
            };
            return {
              ...inGroup,
              during: {
                a1: start('a1', async () => {
                  await until(() => started.has('b1'));
                  if (index !== undefined) await show(db, 'please speak', index);
                }),
                a3: start('a3', () => until(() => started.has('b2'))),
                // Alpha has its summary, and is at work again.
                b1: start('b1', () => until(() => summaries === 1 && started.has('a3'))),
                // A row has the time its tool ended in the previous engine, and
                // the time it began in Go. Results are in a summary by that.
                b1b: () => until(() => hasResult('b1')),
                b2: start('b2', () => {}),
                b2b: () => until(() => hasResult('b2')),
              },
              script: threeSteps(),
              toolResults: {
                a1: words(14_000),
                ...(who === 'both' && { b2: words(14_000) }),
              },
              window: 60_000,
            };
          },
          { ALPHA: 4, BETA: 3, SUPERVISOR: 2, summary: who === 'both' ? 2 : 1 },
        );
      });
    });

    it('go on one after the other when the user approves', async () => {
      const requests = await compare(
        () => ({
          ...inGroup,
          act: async (stage) => {
            await until(async () => (await stage.waitingCalls()).length === 2);
            await until(() => all('waiting_for_async_tool', 'waiting_for_human'));
            await stage.note();
            // Beta still waits for the user while Alpha goes on.
            await approve(stage, 'a1', true);
            await until(() => said('alpha done'));
            await approve(stage, 'b1', true);
            await inGroup.act();
          },
          script: {
            ALPHA: [
              { calls: [guarded('a1')], text: 'alpha one' },
              { calls: [search('a2'), search('a2b')], text: 'alpha two' },
              { text: 'alpha done' },
            ],
            BETA: [
              { calls: [guarded('b1')], text: 'beta one' },
              { calls: [search('b2'), search('b2b')], text: 'beta two' },
              { text: 'beta done' },
            ],
            SUPERVISOR: [...bothSpeak],
          },
          send: { ...inGroup.send, userInterventionConfig: { approvalMode: 'manual' } },
        }),
        { ALPHA: 3, BETA: 3, SUPERVISOR: 2 },
      );
      const [, continued] = requests.filter(({ body }) => speakerOf(body) === 'BETA');
      for (const text of ['alpha one', 'alpha two', 'alpha done'])
        expect(continued.body).toContain(text);
    });

    it.each([
      ['a question of somebody else', 'question', {}, false],
      ['a question of somebody else below its answer', 'alpha one', {}, true],
      [
        'a message to another run',
        'alpha one',
        { steer: true, steerOperationId: 'op_another' },
        true,
      ],
    ])('go on after an approval past %s', async (_, below, metadata, heard) => {
      const requests = await compare(
        () => ({
          ...inGroup,
          act: async (stage) => {
            await until(async () => (await stage.waitingCalls()).length === 1);
            await until(() => hasResult('s2'));
            await until(() => all('waiting_for_async_tool', 'waiting_for_human', 'done'));
            await stage.note();
            await toOthers(below, metadata, true);
            await approve(stage, 'a1', true);
            await inGroup.act();
          },
          script: {
            ALPHA: [
              { calls: [guarded('a1')], text: 'alpha one' },
              { calls: [search('a2'), search('a2b')], text: 'alpha two' },
              { text: 'alpha done' },
            ],
            BETA: [{ text: 'beta done' }],
            SUPERVISOR: [...bothSpeak],
          },
          send: { ...inGroup.send, userInterventionConfig: { approvalMode: 'manual' } },
        }),
        { ALPHA: 3, BETA: 1, SUPERVISOR: 2 },
        { reread: true },
      );
      expect(rereadBy(requests, 'ALPHA')).toEqual([false, heard, heard]);
    });

    it.each([
      ['a question below an answer', 'alpha done', {}, true],
      ['a message to another run', 'alpha done', { steer: true, steerOperationId: 'op_x' }, true],
      ['a question below its own step', 'please speak', {}, true],
      // The conversation goes on past these two without them.
      ['a question below a step of a member', 'beta one', {}, false],
      ['a question below the one it answers', 'question', {}, false],
    ])('give the supervisor its answer past %s', async (_, below, metadata, heard) => {
      const requests = await compare(
        () => ({
          ...inGroup,
          act: async ({ send }) => {
            await inGroup.act();
            await send({ appContext: { groupId, topicId }, prompt: 'And now?' });
          },
          during: {
            // One of the two has told its answer, the other one is still at work. What
            // is written before it is told belongs to the answer with both engines.
            b1: async () => {
              await until(() => hasResult('s1'));
              await toOthers(below, metadata, true);
            },
          },
          script: {
            ALPHA: [{ text: 'alpha done' }],
            BETA: [{ calls: [search('b1')], text: 'beta one' }, { text: 'beta done' }],
            SUPERVISOR: [
              bothSpeak[0],
              { calls: [search('2'), search('2b')], text: 'sup two' },
              { text: 'supervisor done' },
              { text: 'later' },
            ],
          },
        }),
        { ALPHA: 1, BETA: 2, SUPERVISOR: 4 },
        { reread: true },
      );
      // The next question finds the same with both.
      expect(rereadBy(requests, 'SUPERVISOR')).toEqual([false, heard, heard, false]);
    });

    it.each([
      ['after a broadcast', {}],
      ['after one of them summarized it', { window: 60_000 }],
    ])('give the supervisor its own steps back %s', async (_, { window }: { window?: number }) => {
      model.id = 'gpt-4o-mini';
      const { prepare, send } = inGroup;
      await compare(
        () => ({
          ...inGroup,
          prepare: async (db) => {
            await prepare(db);
            await db.update(agents).set({ model: 'gpt-4o-mini' }).where(eq(agents.id, alphaId));
          },
          send: { ...send, prompt: `question ${window ? words(30_000) : ''}` },
          window,
          script: {
            ALPHA: [{ text: 'alpha says' }],
            BETA: [
              // The rows of the two do not depend on who is faster.
              { meanwhile: () => until(() => said('alpha says')), text: 'beta says' },
            ],
            SUPERVISOR: [
              {
                calls: [
                  {
                    args: { agentIds: [alphaId, betaId], instruction: 'answer' },
                    id: 'all',
                    name: 'builtin-group-management____broadcast',
                  },
                ],
                text: 'everyone, please',
              },
              { calls: [search('s1')], text: 'sup one' },
              { calls: [search('s2'), search('s2b')], text: 'sup two' },
              { text: 'supervisor done' },
            ],
          },
        }),
        { ALPHA: 1, BETA: 1, SUPERVISOR: 4, ...(window && { summary: 1 }) },
      );
    });
  });

  describe('an answer that is written again', { timeout: 270_000 }, () => {
    const once = [{ calls: [search('old')], text: 'old look' }, { text: 'old answer' }];
    const regenerate = async ({ send }: Stage, manual = false) => {
      const [question] = await rowsOf(db);
      return send({
        parentMessageId: question.id,
        prompt: 'question',
        resume: true,
        userInterventionConfig: { approvalMode: manual ? 'manual' : 'headless' },
      });
    };
    const send = { prompt: 'question' };

    // 0: back to the first answer. 2: past the last one, as while a new one is made.
    it.each([0, 2])('is followed when the user looks at answer %i meanwhile', async (index) => {
      await compare(
        () => ({
          act: async (stage) => {
            await stage.until('done');
            await regenerate(stage);
          },
          during: { n1: () => show(db, 'question', index) },
          read: treeOf,
          script: {
            ALPHA: [
              ...once,
              { calls: [search('n1')], text: 'new one' },
              { calls: [search('n2'), search('n2b')], text: 'new two' },
              { text: 'new answer' },
            ],
          },
          send,
        }),
        { ALPHA: 5 },
      );
    });

    // The message is stored below the answer the user reads, where the next
    // question finds it.
    it.each([0, 1])('takes in what the user says below answer %i', async (index) => {
      const requests = await compare(
        () => ({
          act: async (stage) => {
            await stage.until('done');
            await regenerate(stage);
            await stage.until('done');
            await stage.send({ prompt: 'And now?' });
          },
          during: {
            n1: async () => {
              await show(db, 'question', index);
              await players.queue('STEER be brief');
            },
          },
          read: treeOf,
          script: {
            ALPHA: [
              ...once,
              { calls: [search('n1')], text: 'new one' },
              { calls: [search('n2'), search('n2b')], text: 'new two' },
              { text: 'new answer' },
              { text: 'later' },
            ],
          },
          send,
        }),
        { ALPHA: 6 },
      );
      for (const { body } of requests.slice(3)) expect(body).toContain('STEER be brief');
      expect(requests[5].body).toContain('new answer');
      expect(requests[5].body.includes('old answer')).toBe(index === 0);
    });

    it('is followed after an approval', async () => {
      await compare(
        () => ({
          act: async (stage) => {
            await stage.until('done');
            await show(db, 'question', 1);
            await regenerate(stage, true);
            await stage.until('waiting_for_human');
            await show(db, 'question', 0);
            await approve(stage, 'n2');
          },
          read: treeOf,
          script: {
            ALPHA: [
              ...once,
              { calls: [search('n1')], text: 'new one' },
              { calls: [guarded('n2')], text: 'new two' },
              { calls: [search('n3'), search('n3b')], text: 'new three' },
              { text: 'new answer' },
            ],
          },
          send,
        }),
        { ALPHA: 6 },
      );
    });

    it('is followed after a summary of its own steps', async () => {
      await compare(
        () => ({
          act: async (stage) => {
            await stage.until('done');
            await show(db, 'question', 1);
            await regenerate(stage);
          },
          read: treeOf,
          script: {
            ALPHA: [
              ...once,
              { calls: [search('n1')], text: 'new one' },
              { calls: [search('n2'), search('n2b')], text: 'new two' },
              { calls: [search('n3'), search('n3b')], text: 'new three' },
              { text: 'new answer' },
            ],
          },
          send,
          toolResults: { n1: words(30_000) },
          window: 60_000,
        }),
        { ALPHA: 6, summary: 1 },
      );
    });
  });

  describe('a prompt that is not stored', { timeout: 270_000 }, () => {
    const prompt = 'PROMPT do the task';
    const long = ' lorem ipsum dolor'.repeat(20_000);
    let last: string;
    /** A plain answer, then an answer that used a tool. */
    const talked =
      ({ first = '', newest = '' } = {}) =>
      async (db: LobeChatDatabase) => {
        const rows = new MessageModel(db, userId);
        const add = async (params: Record<string, unknown>) =>
          (await rows.create({ agentId, topicId, ...params } as never)).id;
        const tool = {
          apiName: 'search',
          arguments: '{"query":"past"}',
          id: 'call_past',
          identifier: 'lobe-web-browsing',
          type: 'builtin',
        };
        let parentId = await add({ content: `Q1${first}`, role: 'user' });
        parentId = await add({ content: 'A1', parentId, role: 'assistant' });
        parentId = await add({ content: 'Q2', parentId, role: 'user' });
        parentId = await add({ content: 'A2-step', parentId, role: 'assistant', tools: [tool] });
        await add({
          content: 'past result',
          parentId,
          plugin: tool,
          role: 'tool',
          tool_call_id: tool.id,
        });
        last = await add({ content: `A2${newest}`, parentId, role: 'assistant' });
      };
    const steps = [
      { calls: [search('1a'), search('1b')], text: 'S1' },
      { calls: [search('2')], text: 'S2' },
      { text: 'S3' },
    ];
    const unstored = {
      prepare: talked(),
      send: { ephemeralUserMessage: prompt, prompt, suppressUserMessage: true },
    };
    /** Hangs under the last answer, the way a member hangs under its supervisor. */
    const stageSend: Scenario['send'] = { ...unstored.send };
    const limited = (historyCount: number) => ({
      chatConfig: { enableHistoryCount: true, historyCount, searchMode: 'auto' as const },
    });

    it('stays after steps with several tools', async () => {
      const requests = await compare(() => ({ ...unstored, script: { ALPHA: [...steps] } }), {
        ALPHA: 3,
      });
      for (const { body } of requests) expect(body).toContain(prompt);
    });

    it.each([0, 1, 2, 5])('counts in a history of %i messages', async (count) => {
      for (const send of [unstored.send, { prompt }])
        await compare(
          () => ({ ...unstored, agent: limited(count), script: { ALPHA: [...steps] }, send }),
          { ALPHA: 3 },
        );
    });

    it('stays when a message joins the run', async () => {
      const requests = await compare(
        () => ({
          ...unstored,
          during: { '1a': () => players.queue('STEER be brief') },
          script: { ALPHA: [...steps] },
        }),
        { ALPHA: 3 },
      );
      expect(requests[2].body).toContain('STEER be brief');
      expect(requests[2].body).toContain(prompt);
    });

    it.each([
      ['a question of somebody else', {}],
      ['a message to another run', { steer: true, steerOperationId: 'op_another' }],
    ])('is not joined by %s', async (_, metadata) => {
      const requests = await compare(
        () => ({
          ...unstored,
          act: async ({ send, until }) => {
            await until('done');
            await send({ prompt: 'And now?' });
          },
          during: {
            '1a': async () => {
              await toOthers('S1', metadata);
              await players.queue('STEER be brief');
            },
          },
          read: treeOf,
          script: { ALPHA: [...steps, { text: 'S4' }] },
        }),
        { ALPHA: 4 },
      );
      for (const { body } of requests.slice(0, 3)) expect(body).not.toContain('NOT FOR YOU');
      expect(requests[2].body).toContain('STEER be brief');
      // It is stored where the user looked, below what somebody wrote meanwhile.
      for (const text of ['NOT FOR YOU', 'STEER be brief', 'S3'])
        expect(requests[3].body).toContain(text);
    });

    it.each([
      ['a question of somebody else', {}],
      ['a message to another run', { steer: true, steerOperationId: 'op_another' }],
    ])('does not bring %s with an approval', async (_, metadata) => {
      const requests = await compare(
        () => ({
          ...unstored,
          act: async (stage) => {
            await stage.until('waiting_for_human');
            await toOthers('S2', metadata);
            await approve(stage, '2');
          },
          script: { ALPHA: [steps[0], { calls: [guarded('2')], text: 'S2' }, steps[2]] },
          send: { ...unstored.send, userInterventionConfig: { approvalMode: 'manual' } },
        }),
        { ALPHA: 3 },
        { reread: true },
      );
      expect(rereadBy(requests, 'ALPHA')).toEqual([false, false, true]);
    });

    it('is not joined by what the user tells a member of the group', async () => {
      const requests = await compare(
        () => ({
          ...inGroup,
          during: {
            a1: async () => {
              const alpha = (await operationsOf(db)).find((run) => run.agentId === alphaId)!;
              await toOthers('alpha one', { steer: true, steerOperationId: alpha.id }, true);
            },
          },
          prepare: async (db) => {
            await inGroup.prepare(db);
            const row = { content: 'Q1', groupId, role: 'user', topicId };
            await new MessageModel(db, userId).create(row as never);
          },
          script: {
            ALPHA: [{ calls: [search('a1')], text: 'alpha one' }, { text: 'alpha says' }],
            SUPERVISOR: [
              { calls: [speak('s1', alphaId)], text: 'please speak' },
              { calls: [search('2'), search('2b')], text: 'sup two' },
              { text: 'supervisor done' },
            ],
          },
          send: { ...inGroup.send, ...unstored.send },
        }),
        { ALPHA: 2, SUPERVISOR: 3 },
      );
      const asked = requests.filter(({ body }) => speakerOf(body) === 'SUPERVISOR');
      for (const { body } of asked) {
        expect(body).toContain(prompt);
        expect(body).not.toContain('NOT FOR YOU');
      }
    });

    it('stays while the run waits for a sub-agent', async () => {
      const requests = await compare(
        () => ({
          ...unstored,
          act: (stage) => stage.vendorAsked(4),
          agent: {
            agencyConfig: { subagent: { model: 'gpt-4o', provider: 'openai' } } as never,
            plugins: ['lobe-agent'],
          },
          prepare: async (db) => {
            await talked()(db);
            stageSend.parentMessageId = last;
          },
          script: {
            ALPHA: [
              {
                calls: [
                  {
                    args: { identifiers: ['lobe-agent'], reason: 'delegate' },
                    id: 'activate',
                    name: 'lobe-activator____activateTools',
                  },
                ],
                text: 'S1',
              },
              {
                calls: [
                  search('2'),
                  {
                    args: { description: 'Look it up', instruction: 'Child task' },
                    id: 'child',
                    name: 'lobe-agent____callSubAgent',
                  },
                ],
                text: 'S2',
              },
              { text: 'S3' },
            ],
            CHILD: [{ text: 'child answer' }],
          },
          send: stageSend,
        }),
        { ALPHA: 3, CHILD: 1 },
      );
      expect(requests[2].body).toContain('child answer');
    });
    it.each([
      ['older history', { first: long }],
      ['the whole history', { newest: long }],
    ])('stays in place after a summary of %s', async (_, filler) => {
      await compare(
        () => ({
          ...unstored,
          prepare: talked(filler),
          script: { ALPHA: [...steps] },
          window: 60_000,
        }),
        { ALPHA: 3, summary: 1 },
      );
    });

    it('is told apart from what the user wrote before and after an approval', async () => {
      await compare(
        () => ({
          ...unstored,
          act: async (stage) => {
            await stage.until('waiting_for_human');
            await approve(stage, '2');
          },
          script: { ALPHA: [steps[0], { calls: [guarded('2')], text: 'S2' }, steps[2]] },
          send: { ...unstored.send, userInterventionConfig: { approvalMode: 'manual' } },
        }),
        { ALPHA: 3 },
      );
    });
  });

  it('tells what was sent at once from what joined a run', { timeout: 180_000 }, async () => {
    const requests = await compare(
      () => ({
        act: async (stage) => {
          await stage.until('done');
          // "Send now" starts a turn of its own.
          await stage.send({ prompt: 'SEND NOW', steer: true });
          await stage.until('done');
          await stage.send({ prompt: 'And now?' });
          await stage.until('done');
          const [joined, now] = (await rowsOf(db))
            .map(({ metadata }) => metadata as Record<string, unknown> | null)
            .filter((metadata) => metadata?.steer);
          expect(joined!.steerOperationId).toBe(stage.operationId);
          expect(now!.steerOperationId).toBeNull();
        },
        during: { '1a': () => players.queue('STEER be brief') },
        read: treeOf,
        script: {
          ALPHA: [
            { calls: [search('1a')], text: 'S1' },
            { text: 'S2' },
            { calls: [search('2'), search('2b')], text: 'S3' },
            { text: 'S4' },
            { text: 'S5' },
          ],
        },
        send: { prompt: 'question' },
      }),
      { ALPHA: 5 },
    );
    expect(requests[4].body).toContain('SEND NOW');
  });

  describe('a conversation that changes its engine', { timeout: 270_000 }, () => {
    const threeTurns = {
      ALPHA: [
        { calls: [search('1a'), search('1b')], text: 'S1' },
        { calls: [search('2')], text: 'S2' },
        { text: 'S3' },
        { calls: [search('3')], text: 'S4' },
        { text: 'S5' },
        { calls: [search('4')], text: 'S6' },
        { text: 'S7' },
      ],
    };
    /** A turn a message joins, the same one again, and one more after it. */
    const turns = async (stage: Stage, move: () => Promise<unknown>) => {
      const userInterventionConfig = { approvalMode: 'headless' as const };
      await stage.until('done');
      await move();
      const [question] = await rowsOf(db);
      // The page turns to the new answer.
      await show(db, 'question', 1);
      const again = await stage.send({
        parentMessageId: question.id,
        prompt: 'question',
        resume: true,
        userInterventionConfig,
      });
      await stage.until('done');
      await stage.send({ prompt: 'And now?', userInterventionConfig });
      return again;
    };
    const during = {
      '1a': () => players.queue('STEER be brief'),
      '3': () => players.queue('STEER be polite'),
      '4': () => players.queue('STEER be quick'),
    };

    it('from the previous one to Go', async () => {
      const requests = await compare(
        () => ({
          act: async (stage) => {
            const again = await turns(stage, stage.moveTopic);
            expect(isGoOperation(again)).toBe(stage.engine === 'go-v1');
          },
          before: true,
          during,
          read: treeOf,
          script: { ALPHA: [...threeTurns.ALPHA] },
          send: { prompt: 'question' },
        }),
        { ALPHA: 7 },
      );
      expect(requests[2].body).toContain('STEER be brief');
    });

    it('from Go to the previous one', async () => {
      const requests = await compare(
        () => ({
          act: async (stage) => {
            const again = await turns(stage, () =>
              db.update(topics).set({ metadata: {} }).where(eq(topics.id, topicId)),
            );
            expect(isGoOperation(again)).toBe(false);
          },
          during,
          read: treeOf,
          script: { ALPHA: [...threeTurns.ALPHA] },
          send: { prompt: 'question' },
        }),
        { ALPHA: 7 },
      );
      expect(requests[4].body).toContain('STEER be polite');
    });
  });
});
