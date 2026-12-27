// @vitest-environment node
/**
 * Two group members answer at the same time, each driven by an instruction of the
 * supervisor that is never stored. Both write into one topic, so what a member reads
 * back between its steps also holds the other one's unfinished work.
 */
import { AgentManagementIdentifier } from '@lobechat/builtin-tool-agent-management';
import { type LobeChatDatabase } from '@lobechat/database';
import {
  agents,
  chatGroups,
  chatGroupsAgents,
  messages,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import type * as ModelRuntimeModule from '@lobechat/model-runtime';
import { eq } from 'drizzle-orm';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { inMemoryAgentStateManager } from '@/server/modules/AgentRuntime/InMemoryAgentStateManager';
import { inMemoryStreamEventManager } from '@/server/modules/AgentRuntime/InMemoryStreamEventManager';
import { ToolExecutionService } from '@/server/services/toolExecution';
import type * as WorkspacePermission from '@/server/services/workspacePermission';

import { aiAgentRouter } from '../../../aiAgent';
import { aiChatRouter } from '../../../aiChat';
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
// Both workspace members may do everything here; what a run reads must not depend on it.
vi.mock('@/server/services/workspacePermission', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspacePermission>()),
  getWorkspaceScopedPermissionMatches: vi.fn(async () => ({
    hasAllScope: true,
    hasOwnerScope: true,
  })),
  resolveWorkspaceGrantedPermissions: vi.fn(async () => []),
}));

type Member = 'ALPHA' | 'BETA' | 'SUPERVISOR';

let userId: string;
let script: Record<Member, ScriptedTurn[]>;
let requests: Record<Member, string[][]>;
let summaryRequests: string[];
/** Runs while the named tool call executes, i.e. in the middle of a step. */
let duringTool: Record<string, () => Promise<unknown>>;
let toolResults: Record<string, string>;
/** Runs before the model gives the named answer, i.e. while other runs wait for it. */
let beforeAnswer: Record<string, () => Promise<unknown>>;

beforeEach(async () => {
  testDB = await getTestDB();
  userId = await createTestUser(testDB);
  requests = { ALPHA: [], BETA: [], SUPERVISOR: [] };
  summaryRequests = [];
  duringTool = {};
  toolResults = {};
  beforeAnswer = {};
  model.contextWindowTokens = undefined;

  let turn = 0;
  vi.spyOn(OpenAI.Responses.prototype, 'create').mockImplementation((async (body: any) => {
    const text = JSON.stringify(body);
    const member = (['SUPERVISOR', 'ALPHA', 'BETA'] as const).find((name) =>
      text.includes(`ROLE_${name}`),
    );
    // A summary is asked for in the run's own request, or in one of its own without the agent.
    if (!member || JSON.stringify(body.input.at(-1)).includes('[Context compression]')) {
      summaryRequests.push(text);
      return createScriptedTurn({ text: `SUMMARY ${summaryRequests.length}` }, turn++);
    }
    requests[member].push(outline(structuredClone(body)));
    const next = script[member].shift()!;
    await beforeAnswer[next.text]?.();
    return createScriptedTurn(next, turn++);
  }) as any);

  // Only a search is scripted: group tools and called agents fork real runs.
  const executeTool = ToolExecutionService.prototype.executeTool;
  vi.spyOn(ToolExecutionService.prototype, 'executeTool').mockImplementation(async function (
    this: ToolExecutionService,
    ...args
  ) {
    const [tool] = args;
    if (tool.identifier !== 'lobe-web-browsing') return executeTool.apply(this, args);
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

const createGroup = async (workspaceId?: string) => {
  const [supervisor, alpha, beta] = await testDB
    .insert(agents)
    .values(
      ['SUPERVISOR', 'ALPHA', 'BETA'].map((name) => ({
        chatConfig: { searchMode: 'auto' as const },
        model: 'gpt-5-pro',
        plugins: [AgentManagementIdentifier],
        provider: 'openai',
        systemRole: `ROLE_${name}`,
        title: name,
        userId,
        visibility: 'public' as const,
        workspaceId,
      })),
    )
    .returning();
  const [group] = await testDB
    .insert(chatGroups)
    .values({ title: 'G', userId, workspaceId })
    .returning();
  await testDB.insert(chatGroupsAgents).values([
    { agentId: supervisor.id, chatGroupId: group.id, role: 'supervisor', userId, workspaceId },
    { agentId: alpha.id, chatGroupId: group.id, userId, workspaceId },
    { agentId: beta.id, chatGroupId: group.id, userId, workspaceId },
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

  // Alpha holds the empty answer Beta started with. Beta's summary covers it, together
  // with the work Beta did since.
  it("leaves out the other member's summary of its own steps", async () => {
    await runGroup({ long: ['a1', 'a3', 'a3b', 'b1'] });

    expect(summaryRequests).toHaveLength(3);
    expect(summaryRequests[1]).toContain('beta one');
    // Alpha's second summary replaces its first one and takes nothing from Beta's.
    expect(summaryRequests[2]).toContain('SUMMARY 1');
    expect(summaryRequests[2]).not.toContain('SUMMARY 2');
    expect(requests.ALPHA.at(-1)).toEqual(['SUMMARY', 'S1']);
  }, 90_000);
});

/**
 * A member waits for an agent it called while people keep writing in the topic. Waiting ends
 * with a read of the whole topic, so whatever was written meanwhile is in those rows.
 */
describe('messages written while a member waits', () => {
  interface Conversation {
    /** Id of Alpha's answer that made the call, and of the run that wrote it. */
    answerId: string;
    groupId: string;
    operationId: string;
    supervisorId: string;
    topicId: string;
  }

  interface SendOptions {
    sender?: string;
    steer?: boolean;
    workspaceId?: string;
  }

  const activate = {
    args: { identifiers: [AgentManagementIdentifier], reason: 'delegate' },
    id: 'activate',
    name: 'lobe-activator____activateTools',
  };

  /** Runs `write` while Alpha waits and returns the requests Alpha sent after that. */
  const runWaiting = async (
    write: (conversation: Conversation) => Promise<{ operationId?: string } | void>,
    workspaceId?: string,
  ) => {
    const { alpha, beta, group, supervisor } = await createGroup(workspaceId);
    const ask = {
      args: { agentId: beta.id, instruction: 'Look it up' },
      id: 'ask',
      name: `${AgentManagementIdentifier}____callAgent`,
    };
    script = {
      ALPHA: [
        { calls: [activate], text: 'alpha one' },
        { calls: [ask], text: 'alpha two' },
        { calls: [search('a3')], text: 'alpha three' },
        { text: 'alpha done' },
      ],
      BETA: [{ text: 'beta answers' }],
      SUPERVISOR: [
        { calls: [speak('call_alpha', alpha.id, 'S1 is for alpha')], text: 'please speak' },
        { text: 'supervisor done' },
        { text: 'supervisor done' },
      ],
    };

    const startedIds: string[] = [];
    beforeAnswer['beta answers'] = async () => {
      const rows = await testDB.select().from(messages).where(eq(messages.userId, userId));
      const answer = rows.find(({ content }) => content === 'alpha two')!;
      const { operationId } = answer.metadata as { operationId: string };
      await vi.waitFor(async () => {
        const state = await inMemoryAgentStateManager.loadAgentState(operationId);
        expect(state?.status).toBe('waiting_for_async_tool');
      });
      const started = await write({
        answerId: answer.id,
        groupId: group.id,
        operationId,
        supervisorId: supervisor.id,
        topicId: answer.topicId!,
      });
      if (started?.operationId) startedIds.push(started.operationId);
    };

    const run = await aiAgentRouter
      .createCaller({ jwtPayload: { userId }, userId, workspaceId } as any)
      .execGroupAgent({ agentId: supervisor.id, groupId: group.id, message: 'Q1' });
    const state = await waitForOperationComplete(inMemoryAgentStateManager, run.operationId);
    expect(state.status).toBe('done');
    for (const id of startedIds) await waitForOperationComplete(inMemoryAgentStateManager, id);

    expect(requests.ALPHA).toHaveLength(4);
    return requests.ALPHA.slice(2);
  };

  const alone = [
    ['Q1', 'S1', ...step('activate'), ...step('ask')],
    ['Q1', 'S1', ...step('activate'), ...step('ask'), ...step('a3')],
  ];

  /** What the composer does: the message is stored and a run of its own starts. */
  const send = (
    { groupId, supervisorId, topicId }: Conversation,
    { sender = userId, steer, workspaceId }: SendOptions = {},
  ) =>
    aiAgentRouter
      .createCaller({ jwtPayload: { userId: sender }, userId: sender, workspaceId } as any)
      .execAgent({
        agentId: supervisorId,
        appContext: { groupId, topicId },
        prompt: 'Q2',
        steer,
      });

  const findSent = async () => {
    const [sent] = await testDB.select().from(messages).where(eq(messages.content, 'Q2'));
    return sent;
  };

  it('leaves out a new message of the same user', async () => {
    const after = await runWaiting((conversation) => send(conversation));

    expect(await findSent()).toMatchObject({ role: 'user', userId });
    expect(after).toEqual(alone);
  }, 60_000);

  it('leaves out a new message of another workspace member', async () => {
    const colleagueId = await createTestUser(testDB);
    const workspaceId = `ws-${userId}`;
    await testDB
      .insert(workspaces)
      .values({ id: workspaceId, name: workspaceId, primaryOwnerId: userId, slug: workspaceId });

    const after = await runWaiting(
      (conversation) => send(conversation, { sender: colleagueId, workspaceId }),
      workspaceId,
    );

    expect(await findSent()).toMatchObject({ role: 'user', userId: colleagueId });
    expect(after).toEqual(alone);
    await cleanupTestUser(testDB, colleagueId);
  }, 60_000);

  // "Send now" marks its message as steered, yet it starts a turn of its own. Both ways
  // of sending hang it under the newest answer, which is the waiting member's.
  it.each(['server', 'browser'])(
    'leaves out a message sent now to a %s run',
    async (runtime) => {
      let answerId: string;
      const after = await runWaiting(async (conversation) => {
        answerId = conversation.answerId;
        if (runtime === 'server') return send(conversation, { steer: true });
        await aiChatRouter
          .createCaller({ jwtPayload: { userId }, userId } as any)
          .sendMessageInServer({
            agentId: conversation.supervisorId,
            groupId: conversation.groupId,
            newAssistantMessage: { model: 'gpt-5-pro', provider: 'openai' },
            newUserMessage: { content: 'Q2', metadata: { steer: true }, parentId: answerId },
            topicId: conversation.topicId,
          });
      });

      expect(await findSent()).toMatchObject({ metadata: { steer: true }, parentId: answerId! });
      expect(after).toEqual(alone);
    },
    60_000,
  );

  it('adds a message that was steered into the waiting run', async () => {
    const after = await runWaiting(async ({ answerId, groupId, operationId, topicId }) => {
      // The row `injectQueuedFollowUp` writes.
      await new MessageModel(testDB, userId).create({
        content: 'STEER',
        groupId,
        metadata: { steer: true, steerOperationId: operationId },
        parentId: answerId,
        role: 'user',
        topicId,
      } as any);
    });

    expect(after).toEqual([
      [...alone[0], 'STEER'],
      [...alone[0], 'STEER', ...step('a3')],
    ]);
  }, 60_000);
});
