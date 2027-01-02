// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, messagePlugins, messages, userInstalledPlugins } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { asc, eq } from 'drizzle-orm';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { inMemoryAgentStateManager } from '@/server/modules/AgentRuntime/InMemoryAgentStateManager';
import { inMemoryStreamEventManager } from '@/server/modules/AgentRuntime/InMemoryStreamEventManager';
import { MCPService } from '@/server/services/mcp';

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

let userId: string;
let requests: any[][];
let callTool: any;

/** The model saves one note per id in its first reply, then answers. */
const model = (ids: string[]) =>
  vi.spyOn(OpenAI.Responses.prototype, 'create').mockImplementation((async (body: any) => {
    requests.push(structuredClone(body.input));
    const name = body.tools?.find((tool: any) => tool.name.includes('create_note'))?.name;
    const items =
      requests.length > 1
        ? []
        : ids.map((id) => ({
            arguments: JSON.stringify({ title: id }),
            call_id: id,
            name,
            type: 'function_call',
          }));
    const response = { created_at: 1, id: 'resp', model: 'gpt-5-pro', object: 'response' };
    return createMockResponsesStream([
      { response: { ...response, output: [], status: 'in_progress' }, type: 'response.created' },
      {
        content_index: 0,
        delta: requests.length > 1 ? 'saved' : 'saving',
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
  }) as any);

const rows = () =>
  testDB
    .select({
      content: messages.content,
      id: messages.id,
      parentId: messages.parentId,
      role: messages.role,
      toolCallId: messagePlugins.toolCallId,
    })
    .from(messages)
    .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(eq(messages.userId, userId))
    .orderBy(asc(messages.createdAt));
const caller = () => aiAgentRouter.createCaller({ jwtPayload: { userId }, userId } as any);

beforeEach(async () => {
  testDB = await getTestDB();
  userId = await createTestUser(testDB);
  requests = [];
  callTool = vi
    .spyOn(MCPService.prototype, 'callTool')
    .mockImplementation(async ({ argsStr }: any) => ({
      content: `stored ${JSON.parse(argsStr).title}`,
      state: {},
      success: true,
    }));
});
afterEach(async () => {
  await cleanupTestUser(testDB, userId);
  vi.restoreAllMocks();
  inMemoryAgentStateManager.clear();
  inMemoryStreamEventManager.clear();
});

/** Runs until the notes wait for the user. */
const park = async (ids: string[]) => {
  model(ids);
  await testDB.insert(userInstalledPlugins).values({
    customParams: { mcp: { type: 'http', url: 'https://example.com/mcp' } },
    identifier: 'notes',
    manifest: {
      api: [
        {
          description: 'Save a note',
          name: 'create_note',
          parameters: { properties: { title: { type: 'string' } }, type: 'object' },
        },
      ],
      identifier: 'notes',
      meta: { title: 'Notes' },
      type: 'mcp',
      version: '1',
    } as any,
    type: 'customPlugin',
    userId,
  });
  const [agent] = await testDB
    .insert(agents)
    .values({
      chatConfig: { searchMode: 'off', toolMode: 'custom' },
      model: 'gpt-5-pro',
      plugins: ['notes'],
      provider: 'openai',
      title: 'Notes',
      userId,
    })
    .returning();
  const run = await caller().execAgent({
    agentId: agent.id,
    prompt: 'save it',
    userInterventionConfig: { allowList: [], approvalMode: 'allow-list' },
  });
  const state = await waitForOperationComplete(inMemoryAgentStateManager, run.operationId);
  expect(state.status).toBe('waiting_for_human');
  expect(callTool).not.toHaveBeenCalled();
  return { ...run, agentId: agent.id };
};

describe('approving a call of an MCP server on its card', () => {
  const approve = async (run: Awaited<ReturnType<typeof park>>, toolCallId: string) => {
    const row = (await rows()).find((item) => item.toolCallId === toolCallId)!;
    const resumed = await caller().execAgent({
      agentId: run.agentId,
      appContext: { topicId: run.topicId },
      parentMessageId: row.id,
      prompt: '',
      resumeApproval: { decision: 'approved', parentMessageId: row.id, toolCallId },
      userInterventionConfig: { allowList: [], approvalMode: 'allow-list' },
    });
    return waitForOperationComplete(inMemoryAgentStateManager, resumed.operationId);
  };

  it('runs it, and stores the result where the call was waiting', async () => {
    const run = await park(['note-1']);
    const before = await rows();
    const state = await approve(run, 'note-1');

    expect(state.status).toBe('done');
    expect(callTool).toHaveBeenCalledTimes(1);
    const after = await rows();
    const assistant = before.find(({ content }) => content === 'saving')!;
    expect(after.filter(({ role }) => role === 'tool')).toEqual([
      expect.objectContaining({
        content: 'stored note-1',
        id: before.find(({ role }) => role === 'tool')!.id,
        parentId: assistant.id,
      }),
    ]);
    // One answer, below the result.
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({
      content: 'saved',
      parentId: after.find(({ role }) => role === 'tool')!.id,
    });
    expect(requests).toHaveLength(2);
    expect(requests[1].filter((item) => item.type?.startsWith('function_call'))).toEqual([
      expect.objectContaining({ call_id: 'note-1', type: 'function_call' }),
      expect.objectContaining({ call_id: 'note-1', output: 'stored note-1' }),
    ]);
  }, 60_000);

  it('runs each of several calls that are approved one after the other', async () => {
    const run = await park(['note-1', 'note-2']);
    expect((await approve(run, 'note-1')).status).toBe('waiting_for_human');
    expect(callTool).toHaveBeenCalledTimes(1);
    expect((await approve(run, 'note-2')).status).toBe('done');

    expect(callTool).toHaveBeenCalledTimes(2);
    const tools = (await rows()).filter(({ role }) => role === 'tool');
    expect(tools.map(({ content }) => content).sort()).toEqual(['stored note-1', 'stored note-2']);
    expect(new Set(tools.map(({ parentId }) => parentId)).size).toBe(1);
  }, 60_000);

  it('runs it when the waiting operation itself goes on', async () => {
    const run = await park(['note-1']);
    const row = (await rows()).find(({ role }) => role === 'tool')!;
    const parked = await inMemoryAgentStateManager.loadAgentState(run.operationId);
    await caller().processHumanIntervention({
      action: 'approve',
      data: { approvedToolCall: (parked!.pendingToolsCalling as any[])[0] },
      operationId: run.operationId,
      stepIndex: parked!.stepCount,
      toolMessageId: row.id,
    });
    await vi.waitFor(
      async () =>
        expect((await inMemoryAgentStateManager.loadAgentState(run.operationId))?.status).toBe(
          'done',
        ),
      { timeout: 20_000 },
    );
    expect((await rows()).find(({ id }) => id === row.id)).toMatchObject({
      content: 'stored note-1',
      parentId: row.parentId,
    });
  }, 60_000);
});
