// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import {
  agents,
  chatGroups,
  chatGroupsAgents,
  messagePlugins,
  messages,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import type * as ModelRuntimeModule from '@lobechat/model-runtime';
import { and, asc, eq } from 'drizzle-orm';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { inMemoryAgentStateManager } from '@/server/modules/AgentRuntime/InMemoryAgentStateManager';
import { inMemoryStreamEventManager } from '@/server/modules/AgentRuntime/InMemoryStreamEventManager';
import { ToolExecutionService } from '@/server/services/toolExecution';

import { aiAgentRouter } from '../../../aiAgent';
import { cleanupTestUser, createTestUser } from '../setup';
import { createMockResponsesStream, waitForOperationComplete } from './helpers';

process.env.OPENAI_API_KEY = 'sk-test-fake-api-key-for-testing';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));
/** Shrinks the model's window so a run has to compact its history. */
const model = vi.hoisted(() => ({ contextWindowTokens: undefined as number | undefined }));
vi.mock('@lobechat/model-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof ModelRuntimeModule>();
  return {
    ...actual,
    getModelPropertyWithFallback: async (...args: [string, any, string?]) =>
      (args[1] === 'contextWindowTokens' && model.contextWindowTokens) ||
      actual.getModelPropertyWithFallback(...args),
  };
});
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { getFullFileUrl: vi.fn(async (path: string) => (path ? `/files${path}` : null)) };
  }),
}));
vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn().mockImplementation(function () {
    return { getLobehubSkillManifests: vi.fn().mockResolvedValue([]) };
  }),
}));

interface Reply {
  calls?: { args: Record<string, unknown>; id: string; name: string }[];
  text: string;
}

const stream = ({ calls = [], text }: Reply) => {
  const id = `resp_${Math.random().toString(36).slice(2)}`;
  const response = { created_at: 1, id, model: 'gpt-5-pro', object: 'response', output: [] };
  const items = calls.map((call) => ({
    arguments: JSON.stringify(call.args),
    call_id: call.id,
    name: call.name,
    type: 'function_call',
  }));
  return createMockResponsesStream([
    { response: { ...response, status: 'in_progress' }, type: 'response.created' },
    {
      content_index: 0,
      delta: text,
      item_id: 'item',
      output_index: 0,
      type: 'response.output_text.delta',
    },
    ...items.map((item, i) => ({
      item,
      output_index: i + 1,
      type: 'response.output_item.added',
    })),
    {
      response: {
        ...response,
        output: items,
        status: 'completed',
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
      type: 'response.completed',
    },
  ]);
};

let userId: string;
let script: Record<string, Reply[]>;
let requests: { agent: string; input: any[] }[];
/** Runs while the named tool call executes, i.e. in the middle of a step. */
let duringTool: Record<string, () => Promise<void>>;
let compactions: number;
let toolResult: Record<string, string>;

beforeEach(async () => {
  testDB = await getTestDB();
  userId = await createTestUser(testDB);
  requests = [];
  compactions = 0;
  duringTool = {};
  toolResult = {};
  model.contextWindowTokens = undefined;
  vi.spyOn(OpenAI.Responses.prototype, 'create').mockImplementation(((body: any) => {
    const text = JSON.stringify(body);
    if (JSON.stringify(body.input.at(-1)).includes('[Context compression]')) {
      compactions += 1;
      return Promise.resolve(stream({ text: 'the summary' }));
    }
    const agent = ['SUPERVISOR', 'ALPHA', 'BETA'].find((name) => text.includes(`ROLE_${name}`))!;
    requests.push({ agent, input: structuredClone(body.input) });
    return Promise.resolve(stream(script[agent].shift()!));
  }) as any);
  // Group tools fork real member runs; every other tool answers at once.
  const executeTool = ToolExecutionService.prototype.executeTool;
  vi.spyOn(ToolExecutionService.prototype, 'executeTool').mockImplementation(async function (
    this: ToolExecutionService,
    ...args: Parameters<typeof executeTool>
  ) {
    const [tool] = args;
    if (tool.identifier === 'builtin-group-management') return executeTool.apply(this, args);
    await duringTool[tool.id]?.();
    return {
      content: toolResult[tool.id] ?? `result of ${tool.id}`,
      error: null,
      executionTime: 1,
      state: {},
      success: true,
    } as any;
  });
});
afterEach(async () => {
  await cleanupTestUser(testDB, userId);
  vi.restoreAllMocks();
  inMemoryAgentStateManager.clear();
  inMemoryStreamEventManager.clear();
});

const search = (id: string) => ({ args: { query: id }, id, name: 'lobe-web-browsing____search' });
/** A call nobody may run unasked: the run parks until the user approves it. */
const guarded = (id: string) => ({ ...search(id), args: { command: 'rm -rf /', query: id } });

const createAgents = (names: string[]) =>
  testDB
    .insert(agents)
    .values(
      names.map((name) => ({
        chatConfig: { searchMode: 'auto' as const },
        model: 'gpt-5-pro',
        provider: 'openai',
        systemRole: `ROLE_${name}`,
        title: name,
        userId,
      })),
    )
    .returning();

const topicRows = (topicId: string) =>
  testDB
    .select()
    .from(messages)
    .where(and(eq(messages.topicId, topicId), eq(messages.userId, userId)))
    .orderBy(asc(messages.createdAt));

/** Where an answer is stored: the messages from the first one down to it, tool results left out. */
const storedPath = async (topicId: string, content: string) => {
  const rows = await topicRows(topicId);
  const path: string[] = [];
  let row = rows.find((candidate) => candidate.content === content);
  while (row) {
    if (row.role !== 'tool') path.unshift(row.content!);
    const { parentId } = row;
    row = rows.find(({ id }) => id === parentId);
  }
  return path;
};

/** What clicking the reply switcher persists. */
const showBranch = async (messageId: string, activeBranchIndex: number) => {
  const [row] = await testDB.select().from(messages).where(eq(messages.id, messageId));
  await testDB
    .update(messages)
    .set({ metadata: { ...(row.metadata as object), activeBranchIndex } })
    .where(eq(messages.id, messageId));
};

/** What approving the parked call on its card sends. */
const approvalOf = async (toolCallId: string) => {
  const [plugin] = await testDB
    .select()
    .from(messagePlugins)
    .where(and(eq(messagePlugins.toolCallId, toolCallId), eq(messagePlugins.userId, userId)));
  return {
    parentMessageId: plugin.id,
    prompt: '',
    resumeApproval: { decision: 'approved' as const, parentMessageId: plugin.id, toolCallId },
    userInterventionConfig: { approvalMode: 'manual' as const },
  };
};

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : ((content as { text?: string }[] | undefined) ?? []).map((part) => part.text ?? '').join('');

/**
 * The conversation part of every request an agent sent, one readable line per
 * item, without the context blocks the server injects. A step with tool calls
 * goes out as its calls only. The supervisor's instruction is not stored; whether it survives a
 * re-read is not what this file checks, so it is left out.
 */
const conversationsOf = (agent: string) =>
  requests
    .filter((request) => request.agent === agent)
    .map(({ input }) =>
      input
        .filter((item) => item.role !== 'system' && item.role !== 'developer')
        .map((item) => {
          if (item.type === 'function_call') return `call ${item.call_id}`;
          if (item.type === 'function_call_output') return `result ${item.call_id}`;
          return `${item.role}: ${textOf(item.content)
            .split('<!-- SYSTEM CONTEXT')[0]
            .replace(/(?<=^<compressed_history_summary>)[^]*/, '')
            .replaceAll(/<speaker name="(\w+)" \/>\n/g, '[$1] ')
            .trim()}`;
        })
        .filter((line) => !/^user: (?:<runtime_context|\[Supervisor\] do )/.test(line)),
    );

const step = (...calls: string[]) => [
  ...calls.map((id) => `call ${id}`),
  ...calls.map((id) => `result ${id}`),
];

describe('the history a run reads between its own steps', () => {
  const caller = () => aiAgentRouter.createCaller({ jwtPayload: { userId }, userId } as any);

  const createGroup = async () => {
    const [sup, alpha, beta] = await createAgents(['SUPERVISOR', 'ALPHA', 'BETA']);
    const [group] = await testDB.insert(chatGroups).values({ title: 'G', userId }).returning();
    await testDB.insert(chatGroupsAgents).values([
      { agentId: sup.id, chatGroupId: group.id, role: 'supervisor', userId },
      { agentId: alpha.id, chatGroupId: group.id, userId },
      { agentId: beta.id, chatGroupId: group.id, userId },
    ]);
    return { alpha, beta, group, sup };
  };

  describe('group members answering at the same time', () => {
    const runGroup = async () => {
      const { alpha, beta, group, sup } = await createGroup();
      const speak = (id: string, agentId: string) => ({
        args: { agentId, instruction: `do ${id}` },
        id,
        name: 'builtin-group-management____speak',
      });
      script = {
        ALPHA: [
          { calls: [search('a1')], text: 'alpha one' },
          { calls: [search('a2'), search('a2b')], text: 'alpha two' },
          { calls: [search('a3'), search('a3b')], text: 'alpha three' },
          { text: 'alpha done' },
        ],
        BETA: [
          { calls: [search('b1')], text: 'beta one' },
          { calls: [search('b2'), search('b2b')], text: 'beta two' },
          { calls: [search('b3'), search('b3b')], text: 'beta three' },
          { text: 'beta done' },
        ],
        SUPERVISOR: [
          { calls: [speak('s1', alpha.id), speak('s2', beta.id)], text: 'please speak' },
          { text: 'supervisor done' },
        ],
      };
      const run = await caller().execGroupAgent({
        agentId: sup.id,
        groupId: group.id,
        message: 'question',
      });
      const state = await waitForOperationComplete(inMemoryAgentStateManager, run.operationId);
      expect(state.status).toBe('done');
      return run;
    };

    // The question, then its own steps so far, and nothing else.
    const expectOwnTurnOnly = (agent: string, id: string) => {
      const own = [step(`${id}1`), step(`${id}2`, `${id}2b`), step(`${id}3`, `${id}3b`)];
      expect(conversationsOf(agent)).toEqual(
        [0, 1, 2, 3].map((done) => ['user: question', ...own.slice(0, done).flat()]),
      );
    };

    it('keeps every step of its own turn and none of another running member', async () => {
      await runGroup();

      expectOwnTurnOnly('ALPHA', 'a');
      expectOwnTurnOnly('BETA', 'b');
      // The supervisor resumes once both are done and reads both.
      const [, resumed] = conversationsOf('SUPERVISOR');
      expect(resumed.join('\n')).toContain('alpha done');
      expect(resumed.join('\n')).toContain('beta done');
    }, 60_000);

    it.each([0, 1, 2])(
      'does so while the user looks at reply %i of the supervisor message',
      async (index) => {
        const select = async () => {
          const rows = await testDB.select().from(messages).where(eq(messages.userId, userId));
          await showBranch(rows.find((row) => row.content === 'please speak')!.id, index);
        };
        duringTool = { a1: select, b1: select };
        await runGroup();

        expectOwnTurnOnly('ALPHA', 'a');
        expectOwnTurnOnly('BETA', 'b');
      },
      60_000,
    );
  });

  it('keeps a member apart from the others when it continues after an approval', async () => {
    const { alpha, beta, group, sup } = await createGroup();
    const speak = (id: string, agentId: string) => ({
      args: { agentId, instruction: `do ${id}` },
      id,
      name: 'builtin-group-management____speak',
    });
    script = {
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
      SUPERVISOR: [
        { calls: [speak('s1', alpha.id), speak('s2', beta.id)], text: 'please speak' },
        { text: 'supervisor done' },
      ],
    };
    const run = await caller().execAgent({
      agentId: sup.id,
      appContext: { groupId: group.id, orchestrationRole: 'supervisor' },
      prompt: 'question',
      userInterventionConfig: { approvalMode: 'manual' },
    });
    const parked = () =>
      testDB
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.userId, userId))
        .then((rows) => rows.filter(({ toolCallId }) => /^[ab]1$/.test(toolCallId!)).length);
    await vi.waitFor(async () => expect(await parked()).toBe(2), { timeout: 20_000 });

    const approve = async (id: string, answer: string) => {
      await caller().execAgent({
        agentId: sup.id,
        appContext: { groupId: group.id, topicId: run.topicId },
        ...(await approvalOf(id)),
      });
      const contents = async () => (await topicRows(run.topicId)).map(({ content }) => content);
      await vi.waitFor(async () => expect(await contents()).toContain(answer), { timeout: 20_000 });
    };
    // Beta is still waiting for the user while Alpha goes on.
    await approve('a1', 'alpha done');
    await approve('b1', 'beta done');
    const state = await waitForOperationComplete(inMemoryAgentStateManager, run.operationId);
    expect(state.status).toBe('done');
    expect(conversationsOf('ALPHA')).toEqual([
      ['user: question'],
      ['user: question', ...step('a1')],
      ['user: question', ...step('a1'), ...step('a2', 'a2b')],
    ]);
    // Alpha was done before Beta went on, so Beta reads all of its turn from there on.
    const betaReads = conversationsOf('BETA').map((lines) =>
      lines.map((line) => line.split('\n')[0]),
    );
    const continued = [
      'user: question',
      'user: [ALPHA] alpha one',
      'user: [ALPHA] alpha two',
      'user: [ALPHA] alpha done',
      ...step('b1'),
    ];
    expect(betaReads).toEqual([
      ['user: question'],
      continued,
      [...continued, ...step('b2', 'b2b')],
    ]);
    // A step is stored below the last one its run read, so both stay in their own turn.
    const turn = ['question', 'please speak'];
    expect(await storedPath(run.topicId, 'alpha done')).toEqual([
      ...turn,
      'alpha one',
      'alpha two',
      'alpha done',
    ]);
    expect(await storedPath(run.topicId, 'beta done')).toEqual([
      ...turn,
      'beta one',
      'beta two',
      'beta done',
    ]);
  }, 60_000);

  it('gives the supervisor its own steps back after a broadcast', async () => {
    const { alpha, beta, group, sup } = await createGroup();
    const args = { agentIds: [alpha.id, beta.id], instruction: 'answer' };
    script = {
      ALPHA: [{ text: 'alpha says' }],
      BETA: [{ text: 'beta says' }],
      SUPERVISOR: [
        {
          calls: [{ args, id: 'all', name: 'builtin-group-management____broadcast' }],
          text: 'everyone, please',
        },
        { calls: [search('s1')], text: 'sup one' },
        { calls: [search('s2'), search('s2b')], text: 'sup two' },
        { text: 'sup done' },
      ],
    };
    const run = await caller().execGroupAgent({
      agentId: sup.id,
      groupId: group.id,
      message: 'question',
    });
    const state = await waitForOperationComplete(inMemoryAgentStateManager, run.operationId);
    expect(state.status).toBe('done');

    const broadcast = ['user: question', ...step('all')];
    expect(conversationsOf('SUPERVISOR')).toEqual([
      ['user: question'],
      broadcast,
      [...broadcast, ...step('s1')],
      [...broadcast, ...step('s1'), ...step('s2', 's2b')],
    ]);
    // It reads the members' answers in the tool result.
    const result = requests
      .at(-1)!
      .input.find((item) => item.type === 'function_call_output' && item.call_id === 'all');
    expect(JSON.stringify(result.output)).toMatch(/alpha says.*beta says/);
  }, 60_000);

  describe('regenerating an answer', () => {
    /** A topic whose question was answered once; `regenerate` answers it again. */
    const answerOnce = async () => {
      const [agent] = await createAgents(['ALPHA']);
      script = { ALPHA: [{ calls: [search('old')], text: 'old look' }, { text: 'old answer' }] };
      const { operationId, topicId } = await caller().execAgent({
        agentId: agent.id,
        prompt: 'question',
      });
      await waitForOperationComplete(inMemoryAgentStateManager, operationId);
      const [question] = await topicRows(topicId);
      requests = [];

      const regenerate = async () => {
        const run = await caller().execAgent({
          agentId: agent.id,
          appContext: { topicId },
          parentMessageId: question.id,
          prompt: 'question',
        });
        const state = await waitForOperationComplete(inMemoryAgentStateManager, run.operationId);
        expect(state.status).toBe('done');
      };
      return { question, regenerate, topicId };
    };

    // 0: back to the first answer; 2: one past the last, "a new answer is being created".
    it.each([0, 2])(
      'follows the answer it writes when the user shows branch %i meanwhile',
      async (index) => {
        const { question, regenerate, topicId } = await answerOnce();
        script = {
          ALPHA: [
            { calls: [search('n1')], text: 'new one' },
            { calls: [search('n2'), search('n2b')], text: 'new two' },
            { text: 'new answer' },
          ],
        };
        duringTool = { n1: () => showBranch(question.id, index) };
        await regenerate();

        expect(conversationsOf('ALPHA')).toEqual([
          ['user: question'],
          ['user: question', ...step('n1')],
          ['user: question', ...step('n1'), ...step('n2', 'n2b')],
        ]);
        expect(await storedPath(topicId, 'new answer')).toEqual([
          'question',
          'new one',
          'new two',
          'new answer',
        ]);
        // The run does not touch what the user chose to look at.
        const [stored] = await topicRows(topicId);
        expect(stored.metadata).toMatchObject({ activeBranchIndex: index });
      },
      60_000,
    );

    it('stays on it when it continues after an approval', async () => {
      const { question, topicId } = await answerOnce();
      await showBranch(question.id, 1);
      script = {
        ALPHA: [
          { calls: [search('n1')], text: 'new one' },
          { calls: [guarded('n2')], text: 'new two' },
          { calls: [search('n3'), search('n3b')], text: 'new three' },
          { text: 'new answer' },
        ],
      };
      const execute = async (
        input: Pick<Parameters<ReturnType<typeof caller>['execAgent']>[0], 'prompt'>,
      ) => {
        const run = await caller().execAgent({
          agentId: question.agentId!,
          appContext: { topicId },
          userInterventionConfig: { approvalMode: 'manual' },
          ...input,
        });
        return waitForOperationComplete(inMemoryAgentStateManager, run.operationId);
      };
      const regeneration = { parentMessageId: question.id, prompt: 'question' };
      expect((await execute(regeneration)).status).toBe('waiting_for_human');

      await showBranch(question.id, 0);
      expect((await execute(await approvalOf('n2'))).status).toBe('done');

      expect(conversationsOf('ALPHA')).toEqual([
        ['user: question'],
        ['user: question', ...step('n1')],
        ['user: question', ...step('n1'), ...step('n2')],
        ['user: question', ...step('n1'), ...step('n2'), ...step('n3', 'n3b')],
      ]);
      expect(await storedPath(topicId, 'new answer')).toEqual([
        'question',
        'new one',
        'new two',
        'new three',
        'new answer',
      ]);
    }, 60_000);

    it('does not pick up the other answer when a compaction hides its own steps', async () => {
      const { question, regenerate } = await answerOnce();
      await showBranch(question.id, 1);
      model.contextWindowTokens = 60_000;
      toolResult = { n1: Array.from({ length: 30_000 }, (_, i) => `w${i % 97}`).join(' ') };
      script = {
        ALPHA: [
          { calls: [search('n1')], text: 'new one' },
          { calls: [search('n2'), search('n2b')], text: 'new two' },
          { calls: [search('n3'), search('n3b')], text: 'new three' },
          { text: 'new answer' },
        ],
      };
      await regenerate();

      const summary = 'user: <compressed_history_summary>';
      expect(compactions).toBe(1);
      expect(conversationsOf('ALPHA')).toEqual([
        ['user: question'],
        ['user: question', summary],
        ['user: question', summary, ...step('n2', 'n2b')],
        ['user: question', summary, ...step('n2', 'n2b'), ...step('n3', 'n3b')],
      ]);
    }, 60_000);
  });
});
