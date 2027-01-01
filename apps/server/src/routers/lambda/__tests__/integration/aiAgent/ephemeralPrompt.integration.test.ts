// @vitest-environment node
/**
 * A run driven by a prompt that is never stored (`suppressUserMessage` +
 * `ephemeralUserMessage`) must keep that prompt, in place, in every request it
 * sends. Runs the real service on a real database and reads the request bodies.
 */
import { LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import { type LobeChatDatabase } from '@lobechat/database';
import { agents } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { inMemoryAgentStateManager } from '@/server/modules/AgentRuntime/InMemoryAgentStateManager';
import { inMemoryStreamEventManager } from '@/server/modules/AgentRuntime/InMemoryStreamEventManager';
import { AgentRuntimeService } from '@/server/services/agentRuntime';
import { AiAgentService } from '@/server/services/aiAgent';
import { ToolExecutionService } from '@/server/services/toolExecution';

import { cleanupTestUser, createTestUser } from '../setup';
import {
  createScriptedTurn,
  type HistoryFiller,
  outline,
  type ScriptedTurn,
  search,
  seedHistory,
} from './ephemeralPrompt.fixtures';
import { waitForOperationComplete } from './helpers';

process.env.OPENAI_API_KEY = 'sk-test-fake-api-key-for-testing';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      getFileAccessUrl: vi.fn().mockImplementation(async (file: any) => file.url),
      getFullFileUrl: vi.fn().mockImplementation((path: string) => (path ? `/files${path}` : null)),
    };
  }),
}));

const PROMPT = 'PROMPT do the task';
const TIMEOUT = 30_000;
let userId: string;
let requests: any[];
let topicId: string;

beforeEach(async () => {
  testDB = await getTestDB();
  userId = await createTestUser(testDB);
  requests = [];
  const executeTool = ToolExecutionService.prototype.executeTool;
  vi.spyOn(ToolExecutionService.prototype, 'executeTool').mockImplementation(async function (
    this: ToolExecutionService,
    ...args
  ) {
    const [toolCall] = args;
    if (toolCall.identifier !== 'lobe-web-browsing') return executeTool.apply(this, args);
    return {
      content: `result of ${toolCall.id}`,
      error: null,
      executionTime: 1,
      state: {},
      success: true,
    };
  });
});

afterEach(async () => {
  await cleanupTestUser(testDB, userId);
  vi.restoreAllMocks();
  inMemoryAgentStateManager.clear();
  inMemoryStreamEventManager.clear();
});

interface RunOptions {
  filler?: HistoryFiller;
  /** `chatConfig.historyCount`; unlimited when absent. */
  historyCount?: number;
  /** Hang the run under the last answer, the way a group member hangs under its supervisor. */
  replyToLastAnswer?: boolean;
  /** Store the prompt as an ordinary user message, for comparison. */
  stored?: boolean;
}

const run = async (
  turns: ScriptedTurn[],
  { filler, historyCount, replyToLastAnswer, stored }: RunOptions = {},
) => {
  const [agent] = await testDB
    .insert(agents)
    .values({
      agencyConfig: { subagent: { model: 'gpt-5-pro', provider: 'openai' } },
      chatConfig: {
        searchMode: 'auto',
        ...(historyCount !== undefined && { enableHistoryCount: true, historyCount }),
      },
      model: 'gpt-5-pro',
      plugins: [LobeAgentIdentifier],
      provider: 'openai',
      systemRole: 'You are a test agent.',
      userId,
    })
    .returning();
  const history = await seedHistory(testDB, userId, agent.id, filler);
  topicId = history.topicId;

  vi.spyOn(OpenAI.Responses.prototype, 'create').mockImplementation(((body: any) => {
    const turn = requests.push(structuredClone(body)) - 1;
    return Promise.resolve(createScriptedTurn(turns[turn], turn));
  }) as any);

  const result = await new AiAgentService(testDB, userId).execAgent({
    agentId: agent.id,
    appContext: { topicId },
    autoStart: true,
    ...(replyToLastAnswer && { parentMessageId: history.lastMessageId }),
    prompt: PROMPT,
    userInterventionConfig: { approvalMode: 'headless' },
    ...(!stored && { ephemeralUserMessage: PROMPT, suppressUserMessage: true }),
  });
  const state = await waitForOperationComplete(inMemoryAgentStateManager, result.operationId);
  expect(state.status).toBe('done');
  expect(requests).toHaveLength(turns.length);

  return requests.map(outline);
};

const LONG = ' lorem ipsum dolor'.repeat(80_000);
const PAST = ['Q1', 'A1', 'Q2', 'call:call_past', 'result:call_past', 'A2'];
const FIRST = ['call:call_1a', 'call:call_1b', 'result:call_1a', 'result:call_1b'];
const SECOND = ['call:call_2', 'result:call_2'];

/** One step with two tools, one with a single tool, then the answer. */
const TURNS: ScriptedTurn[] = [
  { calls: [search('call_1a'), search('call_1b')], text: 'S1' },
  { calls: [search('call_2')], text: 'S2' },
  { text: 'S3' },
];

describe('a run driven by a prompt that is not stored', () => {
  it(
    'keeps the prompt in place after a step that calls several tools',
    async () => {
      expect(await run(TURNS)).toEqual([
        [...PAST, 'PROMPT'],
        [...PAST, 'PROMPT', ...FIRST],
        [...PAST, 'PROMPT', ...FIRST, ...SECOND],
      ]);
    },
    TIMEOUT,
  );

  it(
    'limits history exactly like a run whose prompt is stored',
    async () => {
      const outlines = await run(TURNS, { historyCount: 2 });
      expect(outlines).toEqual([
        [...PAST.slice(2), 'PROMPT'],
        [...PAST.slice(3), 'PROMPT', ...FIRST],
        [...PAST.slice(3), 'PROMPT', ...FIRST, ...SECOND],
      ]);

      vi.mocked(OpenAI.Responses.prototype.create).mockRestore();
      requests = [];
      expect(await run(TURNS, { historyCount: 2, stored: true })).toEqual(outlines);
    },
    TIMEOUT,
  );

  it(
    'keeps the prompt when the run alone fills the limit',
    async () => {
      expect(await run(TURNS, { historyCount: 0 })).toEqual([
        ['PROMPT'],
        ['PROMPT', ...FIRST],
        ['PROMPT', ...FIRST, ...SECOND],
      ]);
    },
    TIMEOUT,
  );

  it(
    'adds a follow-up that joins the run and keeps the prompt',
    async () => {
      vi.spyOn(AgentRuntimeService.prototype as any, 'injectQueuedFollowUp').mockImplementation(
        async (...args: any[]) => {
          const [operationId, stepIndex, state] = args;
          if (state.messages.at(-1)?.tool_call_id !== 'call_1b' || stepIndex === 0) return;
          const row = await new MessageModel(testDB, userId).create({
            agentId: state.origin.agentId,
            content: 'STEER',
            metadata: { steer: true, steerOperationId: operationId },
            role: 'user',
            topicId,
          });
          return { messageId: row.id };
        },
      );

      expect(await run(TURNS)).toEqual([
        [...PAST, 'PROMPT'],
        [...PAST, 'PROMPT', ...FIRST, 'STEER'],
        [...PAST, 'PROMPT', ...FIRST, 'STEER', ...SECOND],
      ]);
    },
    TIMEOUT,
  );

  it(
    'keeps the prompt when the run resumes after waiting for a sub-agent',
    async () => {
      const activate = {
        args: { identifiers: [LobeAgentIdentifier], reason: 'delegate' },
        id: 'call_activate',
        name: 'lobe-activator____activateTools',
      };
      const delegate = {
        args: { description: 'Look it up', instruction: 'Child task' },
        id: 'call_child',
        name: 'lobe-agent____callSubAgent',
      };
      const outlines = await run(
        [
          { calls: [activate], text: 'S1' },
          { calls: [search('call_2'), delegate], text: 'S2' },
          { text: 'child answer' },
          { text: 'S3' },
        ],
        { replyToLastAnswer: true },
      );

      const activated = ['call:call_activate', 'result:call_activate'];
      expect(outlines[1]).toEqual([...PAST, 'PROMPT', ...activated]);
      expect(outlines[3]).toEqual([
        ...PAST,
        'PROMPT',
        ...activated,
        'call:call_2',
        'call:call_child',
        'result:call_2',
        'result:call_child',
      ]);
      expect(JSON.stringify(requests[3])).toContain('child answer');
    },
    TIMEOUT,
  );

  it(
    'keeps the prompt after the remaining history when older history is compressed',
    async () => {
      const outlines = await run([{ text: 'SUMMARY' }, ...TURNS], {
        filler: { first: LONG },
      });

      // The first request asks for the summary; the run itself starts after it.
      expect(outlines.slice(1)).toEqual([
        ['SUMMARY', ...PAST.slice(1), 'PROMPT'],
        ['SUMMARY', ...PAST.slice(1), 'PROMPT', ...FIRST],
        ['SUMMARY', ...PAST.slice(1), 'PROMPT', ...FIRST, ...SECOND],
      ]);
    },
    TIMEOUT,
  );

  it(
    'does not bring compressed history back after the prompt',
    async () => {
      const outlines = await run([{ text: 'SUMMARY' }, ...TURNS], { filler: { last: LONG } });

      expect(outlines.slice(1)).toEqual([
        ['SUMMARY', 'PROMPT'],
        ['SUMMARY', 'PROMPT', ...FIRST],
        ['SUMMARY', 'PROMPT', ...FIRST, ...SECOND],
      ]);
    },
    TIMEOUT,
  );
});
