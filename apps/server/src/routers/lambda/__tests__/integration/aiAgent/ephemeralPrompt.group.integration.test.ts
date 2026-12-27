// @vitest-environment node
/**
 * Two group members answer at the same time, each driven by an instruction of the
 * supervisor that is never stored. Both write into one topic, so what a member reads
 * back between its steps also holds the other one's unfinished work.
 */
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, chatGroups, chatGroupsAgents, messages } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import type * as ModelRuntimeModule from '@lobechat/model-runtime';
import { eq } from 'drizzle-orm';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { inMemoryAgentStateManager } from '@/server/modules/AgentRuntime/InMemoryAgentStateManager';
import { inMemoryStreamEventManager } from '@/server/modules/AgentRuntime/InMemoryStreamEventManager';
import { ToolExecutionService } from '@/server/services/toolExecution';

import { aiAgentRouter } from '../../../aiAgent';
import { cleanupTestUser, createTestUser } from '../setup';
import { createScriptedTurn, outline, type ScriptedTurn, search } from './ephemeralPrompt.fixtures';
import { waitForOperationComplete } from './helpers';

process.env.OPENAI_API_KEY = 'sk-test-fake-api-key-for-testing';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));
/** Shrinks the model's window so a run has to compress its history. */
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

type Member = 'ALPHA' | 'BETA' | 'SUPERVISOR';

let userId: string;
let script: Record<Member, ScriptedTurn[]>;
let requests: Record<Member, string[][]>;
let summaryRequests: string[];
/** Runs while the named tool call executes, i.e. in the middle of a step. */
let duringTool: Record<string, () => Promise<unknown>>;
let toolResults: Record<string, string>;

beforeEach(async () => {
  testDB = await getTestDB();
  userId = await createTestUser(testDB);
  requests = { ALPHA: [], BETA: [], SUPERVISOR: [] };
  summaryRequests = [];
  duringTool = {};
  toolResults = {};
  model.contextWindowTokens = undefined;

  let turn = 0;
  vi.spyOn(OpenAI.Responses.prototype, 'create').mockImplementation(((body: any) => {
    const text = JSON.stringify(body);
    const member = (['SUPERVISOR', 'ALPHA', 'BETA'] as const).find((name) =>
      text.includes(`ROLE_${name}`),
    );
    // A summary is asked for in the run's own request, or in one of its own without the agent.
    if (!member || JSON.stringify(body.input.at(-1)).includes('[Context compression]')) {
      summaryRequests.push(text);
      return Promise.resolve(createScriptedTurn({ text: 'SUMMARY' }, turn++));
    }
    requests[member].push(outline(structuredClone(body)));
    return Promise.resolve(createScriptedTurn(script[member].shift()!, turn++));
  }) as any);

  // Group tools fork real member runs; every other tool answers at once.
  const executeTool = ToolExecutionService.prototype.executeTool;
  vi.spyOn(ToolExecutionService.prototype, 'executeTool').mockImplementation(async function (
    this: ToolExecutionService,
    ...args
  ) {
    const [tool] = args;
    if (tool.identifier === 'builtin-group-management') return executeTool.apply(this, args);
    await duringTool[tool.id]?.();
    return {
      content: toolResults[tool.id] ?? `result of ${tool.id}`,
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

const createGroup = async () => {
  const [supervisor, alpha, beta] = await testDB
    .insert(agents)
    .values(
      ['SUPERVISOR', 'ALPHA', 'BETA'].map((name) => ({
        chatConfig: { searchMode: 'auto' as const },
        model: 'gpt-5-pro',
        provider: 'openai',
        systemRole: `ROLE_${name}`,
        title: name,
        userId,
      })),
    )
    .returning();
  const [group] = await testDB.insert(chatGroups).values({ title: 'G', userId }).returning();
  await testDB.insert(chatGroupsAgents).values([
    { agentId: supervisor.id, chatGroupId: group.id, role: 'supervisor', userId },
    { agentId: alpha.id, chatGroupId: group.id, userId },
    { agentId: beta.id, chatGroupId: group.id, userId },
  ]);
  return { alpha, beta, group, supervisor };
};

const speak = (id: string, agentId: string, instruction: string) => ({
  args: { agentId, instruction },
  id,
  name: 'builtin-group-management____speak',
});

const step = (...calls: string[]) => [
  ...calls.map((id) => `call:${id}`),
  ...calls.map((id) => `result:${id}`),
];

describe('group members answering at the same time', () => {
  interface Scenario {
    /** Tool calls whose result is long enough to make the member compress. */
    long: string[];
    /** Reply of the supervisor message on display; untouched when absent. */
    shown?: number;
  }

  const runGroup = async ({ long, shown }: Scenario) => {
    const { alpha, beta, group, supervisor } = await createGroup();
    script = {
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
      SUPERVISOR: [
        {
          calls: [
            speak('call_alpha', alpha.id, 'S1 is for alpha'),
            speak('call_beta', beta.id, 'S2 is for beta'),
          ],
          text: 'please speak',
        },
        { text: 'supervisor done' },
      ],
    };
    const longText = Array.from({ length: 14_000 }, (_, i) => `w${i % 97}`).join(' ');
    toolResults = Object.fromEntries(long.map((id) => [id, longText]));

    // Each member reads back while the other one is in the middle of a step.
    const started = new Set<string>();
    const until = (condition: () => boolean) =>
      vi.waitFor(() => expect(condition()).toBe(true), { interval: 20, timeout: 30_000 });
    const start = (id: string, wait: () => Promise<unknown>) => async () => {
      started.add(id);
      await wait();
    };
    duringTool = {
      // What clicking the reply switcher persists.
      a1: async () => {
        if (shown === undefined) return;
        const rows = await testDB.select().from(messages).where(eq(messages.userId, userId));
        const row = rows.find(({ content }) => content === 'please speak')!;
        await testDB
          .update(messages)
          .set({ metadata: { ...(row.metadata as object), activeBranchIndex: shown } })
          .where(eq(messages.id, row.id));
      },
      // The window shrinks here, so Alpha compresses right after this step's read.
      a2: start('a2', async () => {
        await until(() => started.has('b1'));
        model.contextWindowTokens = 60_000;
      }),
      a3: start('a3', () => until(() => started.has('b2'))),
      b1: start('b1', () => until(() => summaryRequests.length === 1 && started.has('a3'))),
      b2: start('b2', async () => {}),
    };

    const run = await aiAgentRouter
      .createCaller({ jwtPayload: { userId }, userId } as any)
      .execGroupAgent({ agentId: supervisor.id, groupId: group.id, message: 'Q1' });
    const state = await waitForOperationComplete(inMemoryAgentStateManager, run.operationId);
    expect(state.status).toBe('done');
  };

  // Which reply is on display decides what a summary shows of the parallel answers.
  it.each([undefined, 0, 1])(
    'keeps each instruction in place through batch reads and a compression (reply %s shown)',
    async (shown) => {
      await runGroup({ long: ['a1'], shown });

      expect(summaryRequests).toHaveLength(1);
      // Alpha summarizes its own first step, not the one Beta is still working on.
      expect(summaryRequests[0]).toContain('alpha one');
      expect(summaryRequests[0]).not.toContain('beta one');
      expect(requests.ALPHA).toEqual([
        ['Q1', 'S1'],
        ['Q1', 'S1', ...step('a1')],
        ['SUMMARY', 'S1', ...step('a2', 'a2b')],
        ['SUMMARY', 'S1', ...step('a2', 'a2b'), ...step('a3', 'a3b')],
      ]);
      expect(requests.BETA).toEqual([
        ['Q1', 'S2'],
        ['Q1', 'S2', ...step('b1', 'b1b')],
        ['Q1', 'S2', ...step('b1', 'b1b'), ...step('b2', 'b2b')],
      ]);
    },
    90_000,
  );

  // Alpha's summary covers the shared history, so Beta takes it over when it compresses.
  it.each([undefined, 0, 1])(
    'keeps each instruction in place when both compress (reply %s shown)',
    async (shown) => {
      await runGroup({ long: ['a1', 'b1'], shown });

      expect(summaryRequests).toHaveLength(2);
      // Alpha summarizes its own first step, not the one Beta is still working on.
      expect(summaryRequests[0]).toContain('alpha one');
      expect(summaryRequests[0]).not.toContain('beta one');
      expect(requests.ALPHA.slice(2)).toEqual([
        ['SUMMARY', 'S1', ...step('a2', 'a2b')],
        ['SUMMARY', 'S1', ...step('a2', 'a2b'), ...step('a3', 'a3b')],
      ]);
      expect(requests.BETA).toEqual([
        ['Q1', 'S2'],
        ['SUMMARY', 'S2', 'SUMMARY'],
        ['SUMMARY', 'S2', 'SUMMARY', ...step('b2', 'b2b')],
      ]);
    },
    90_000,
  );
});
