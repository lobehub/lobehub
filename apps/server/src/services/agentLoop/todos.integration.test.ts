import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { LobeAgentManifest } from '@lobechat/builtin-tool-lobe-agent';
import { ToolsEngine } from '@lobechat/context-engine';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agentOperations,
  agents,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { AdoptFollowUpsRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import {
  ModelMessageSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import * as steer from '../aiAgent/steerQueue';
import { redisService } from '../redis';
import { claim, decide, register } from './actions';
import { adoptFollowUps } from './followUps';
import { payloadFor } from './modelInput';
import { acceptWorkerReceipt } from './receipt.testHelper';
import { singleConnectionTestDB } from './singleConnection.testHelper';
import { sha256 } from './state';
import { deliverDecision } from './successor';
import { todoReminder } from './todoReminder';
import { invokeTool } from './toolAdapter';
import { withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'switch.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('../aiAgent/pipeline/toolDiscovery', () => ({
  discoverTools: async () => {
    const manifest = {
      ...LobeAgentManifest,
      api: LobeAgentManifest.api.filter(({ name }) => name.endsWith('Todos')),
    };
    const toolsEngine = new ToolsEngine({ manifestSchemas: [manifest], enableChecker: () => true });
    const toolsResult = toolsEngine.generateToolsDetailed({
      model: 'model',
      provider: 'provider',
      toolIds: [manifest.identifier],
    });
    return {
      executionPlan: { target: 'sandbox', kind: 'sandbox' },
      toolsEngine,
      toolsResult,
      tools: toolsResult.tools,
      agentPlugins: [manifest.identifier],
      toolExecutorMap: {},
      toolManifestMap: { [manifest.identifier]: manifest },
      toolSourceMap: { [manifest.identifier]: 'builtin' },
    };
  },
}));

const db = await singleConnectionTestDB();
const agentId = 'agt_loop_todos';
const userId = 'loop-todos-user';
const topicId = 'tpc_loop_todos';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  'msg_todos_user',
  'msg_todos_assistant',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });
beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({
    id: agentId,
    userId,
    chatConfig: { newTopicHarness: 'go-v1' },
    plugins: ['lobe-agent'],
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

type Mutation = [apiName: string, args: object];
const add = (text: string): Mutation => ['createTodos', { adds: [text] }];
const begin: Mutation = ['updateTodos', { operations: [{ index: 0, type: 'processing' }] }];
const clear: Mutation = ['clearTodos', { mode: 'all' }];

// Exercise the real manifest, ordered claims, server runtime and durable receipts.
async function start(options?: Parameters<typeof send>[0]) {
  const session = await fixture(false, { disableTools: false, ...options });
  const { turnId, acquired, dispatch } = session;
  await dispatch();
  const plan = acquired.plan!;
  let iterationNo = 0;
  const batch = async (...mutations: Mutation[]) => {
    iterationNo++;
    const entries = mutations.map(([apiName, args], index) => {
      const tool = plan.tools.find((t) => t.namespace === 'lobe-agent' && t.apiName === apiName)!;
      expect(tool).toMatchObject({ ordered: true, executor: 'adapter' });
      const key = turnId + '-' + iterationNo + '-' + index;
      const argumentsJson = JSON.stringify(args);
      return {
        tool,
        proposal: {
          actionId: 'act-' + key,
          dispatchId: 'dispatch-' + key,
          definitionVersion: tool.version,
          originTurn: turnId,
          ownerTurn: turnId,
          iterationNo,
          target: tool.target,
          deadlineMs: BigInt(Date.now() + 120000),
          argsDigest: Buffer.from(sha256(argumentsJson), 'hex'),
          call: { id: 'call-' + key, name: tool.name, index, argumentsJson },
        },
      };
    });
    const registration = create(RegisterRequestSchema, {
      turnId,
      epoch: 1n,
      registrationId: 'batch-' + iterationNo,
      versions: plan.versions,
      proposals: entries.map(({ proposal }) => proposal),
    });
    await withLockedTurn(db, deployment, turnId, (turn) => register(turn, registration));
    // A lost registration response must not count any of the calls twice.
    const replay = await withLockedTurn(db, deployment, turnId, (turn) =>
      register(turn, registration),
    );
    expect(replay.actions.map((action) => action.proposal?.actionId)).toEqual(
      entries.map((entry) => entry.proposal.actionId),
    );
    const results = [];
    for (const { tool, proposal } of entries) {
      const { actionId, dispatchId, argsDigest, call } = proposal;
      const approval =
        replay.actions.find((item) => item.proposal?.actionId === actionId)?.status === 'pending';
      if (approval) {
        const decision = await withLockedTurn(db, deployment, turnId, (turn) =>
          decide(
            turn,
            actionId,
            { version: 1, commandId: 'approve-' + actionId, decision: 'approve' },
            userId,
          ),
        );
        await deliverDecision(db, deployment, decision.eventId!);
      }
      const grant = await withLockedTurn(db, deployment, turnId, (turn) =>
        claim(
          turn,
          deployment,
          create(ClaimRequestSchema, {
            turnId,
            epoch: 1n,
            actionId,
            version: approval ? 2n : 1n,
            claimId: 'claim-' + actionId,
            executor: tool.executor,
            target: tool.target,
            argsDigest,
          }),
        ),
      );
      const request = create(InvokeToolRequestSchema, {
        turnId,
        epoch: 1n,
        actionId,
        dispatchId,
        definitionVersion: tool.version,
        target: tool.target,
        call,
        grant: grant.grant,
      });
      const frames = [];
      for await (const frame of invokeTool(db, deployment, request, new AbortController().signal))
        frames.push(frame);
      const last = frames.at(-1);
      expect(last).toMatchObject({
        complete: true,
        receipt: expect.objectContaining({ dispatchId }),
      });
      await acceptWorkerReceipt(db, deployment, request, last!.receipt!);
      results.push(JSON.parse(last!.receipt!.resultJson));
    }
    return results;
  };
  return { ...session, batch };
}

describe('ordered todo tools without a plan document', () => {
  it('uses the previous successful list in the batch and in later iterations, including an explicit clear', async () => {
    const { batch } = await start();
    const [created, updated] = await batch(add('first'), begin);
    expect(created.state.todos.items).toEqual([{ text: 'first', status: 'todo' }]);
    expect(updated).toMatchObject({
      success: true,
      state: { todos: { items: [{ text: 'first', status: 'processing' }] } },
    });
    const [appended] = await batch(add('second'));
    expect(appended.state.todos.items).toEqual([
      { text: 'first', status: 'processing' },
      { text: 'second', status: 'todo' },
    ]);
    const [cleared, fresh] = await batch(clear, add('third'));
    expect(cleared.state.todos.items).toEqual([]);
    expect(fresh.state.todos.items).toEqual([{ text: 'third', status: 'todo' }]);
  });

  it('repeats the list after a change and at every tenth step', async () => {
    const { acquired, batch, request, turnId } = await start();
    const plan = acquired.plan!;
    const name = plan.tools.find((tool) => tool.apiName === 'createTodos')!.name;
    const at = (iterationNo: number, tool = 'read') =>
      withLockedTurn(db, deployment, turnId, (turn) =>
        todoReminder(
          turn,
          create(StreamModelRequestSchema, {
            ...request,
            iterationNo,
            messages: [
              create(ModelMessageSchema, { role: 'user', content: 'go' }),
              create(ModelMessageSchema, { role: 'tool', toolCallId: 'a', name: tool }),
            ],
          }),
          plan,
        ),
      );
    expect(await at(1)).toBeUndefined();
    await batch(add('first'), begin);
    expect(await at(2)).toBeUndefined();
    const reminder = await at(2, name);
    expect(reminder).toContain('<todo index="0" status="processing">first</todo>');
    // Nine more requests and the one finished group of calls.
    expect(await at(10)).toBe(reminder);
    expect(await at(11)).toBeUndefined();
    const { messages: sent } = await payloadFor(
      { plan, reminder },
      {
        ...request,
        plan: undefined,
        messages: [create(ModelMessageSchema, { role: 'user', content: 'go' })],
      },
    );
    expect(sent.at(-1)).toEqual({ content: reminder, role: 'user' });
    await batch(clear);
    expect(await at(3, name)).toBeUndefined();
  });

  it('uses selected legacy history, ignoring a sibling, invalid or failed states and unrelated tools', async () => {
    const base = { topicId, agentId, userId };
    await db
      .insert(topics)
      .values({ agentId, id: topicId, userId, metadata: { harness: 'go-v1' } });
    const rows = [
      ['old', undefined],
      ['failed', 'old'],
      ['bad', 'failed'],
      ['other', 'bad'],
      ['sibling', 'old'],
    ] as const;
    const msg = (suffix: string) => 'msg_todo_' + suffix;
    await db.insert(messages).values(
      rows.map(([id, parent]) => ({
        ...base,
        id: msg(id),
        role: 'tool',
        parentId: parent && msg(parent),
        content: id,
      })),
    );
    await db.insert(messagePlugins).values(
      rows.map(([id]) => ({
        id: msg(id),
        userId,
        identifier: id === 'other' ? 'unrelated' : 'lobe-agent',
        apiName: 'createTodos',
        toolCallId: 'call-' + id,
        state: {
          ...(id === 'failed' && { status: 'failed' }),
          todos: [{ status: id === 'bad' ? 'invalid' : 'todo', text: id }],
        },
      })),
    );
    const { batch } = await start({ appContext: { topicId }, parentMessageId: msg('other') });
    const [updated] = await batch(begin);
    expect(updated.state.todos.items).toEqual([{ text: 'old', status: 'processing' }]);
    const [invalid] = await batch(['updateTodos', { operations: [{ index: 99, type: 'remove' }] }]);
    expect(invalid.success).toBe(false);
    const [appended] = await batch(add('next'));
    expect(appended.state.todos.items).toEqual([
      { text: 'old', status: 'processing' },
      { text: 'next', status: 'todo' },
    ]);
  });

  it('pauses the eleventh consecutive mutation and resets on user input without losing the list', async () => {
    const { batch, turnId } = await start();
    const drain = vi.spyOn(steer, 'drainOwnFollowUps');
    vi.spyOn(redisService.steerQueue, 'settle').mockResolvedValue();
    vi.spyOn(redisService.steerQueue, 'confirmWritten').mockResolvedValue();
    const command = (prompt: string, iterationNo: number, followUpMode: 'queue' | 'steer') => {
      drain.mockResolvedValueOnce({
        drainId: 'batch-' + iterationNo,
        entries: [
          {
            userId,
            id: 'cmd-' + iterationNo,
            followUpMode,
            createdAt: Date.now(),
            request: { agentId, prompt, appContext: { topicId } },
          },
        ],
      });
      return adoptFollowUps(
        db,
        deployment,
        create(AdoptFollowUpsRequestSchema, { turnId, epoch: 1n, iterationNo, seenSeq: 1n }),
      );
    };
    const first = await batch(...Array.from({ length: 9 }, (_, index) => add('task ' + index)));
    expect(first.every((item) => item.success)).toBe(true);
    // A queued follow-up belongs to the successor. Only steering interrupts this turn.
    expect((await command('next turn', 2, 'queue')).messages).toHaveLength(0);
    const [last, paused] = await batch(add('last'), clear);
    expect(last.state.todos.items).toHaveLength(10);
    expect(paused).toMatchObject({
      success: false,
      content: expect.stringContaining('Todo tools paused'),
    });
    expect((await command('continue with a new task', 3, 'steer')).messages).toHaveLength(1);
    const [next] = await batch(add('after user input'));
    expect(next.state.todos.items).toHaveLength(11);
    expect(next.state.todos.items[10]).toEqual({ text: 'after user input', status: 'todo' });
  });

  it('restores only the declared inline tool result when the new message parents off the assistant', async () => {
    const base = { topicId, agentId, userId };
    await db
      .insert(topics)
      .values({ agentId, id: topicId, userId, metadata: { harness: 'go-v1' } });
    const parentId = 'msg_todo_parent';
    await db.insert(messages).values([
      {
        ...base,
        id: parentId,
        role: 'assistant',
        content: 'calling',
        tools: [
          {
            id: 'inline',
            identifier: 'lobe-agent',
            apiName: 'createTodos',
            arguments: '{}',
            result_msg_id: 'msg_selected',
          },
        ],
      },
      { ...base, id: 'msg_sibling', role: 'tool', parentId, content: 'other' },
      { ...base, id: 'msg_selected', role: 'tool', parentId, content: 'retained' },
    ]);
    await db.insert(messagePlugins).values(
      ['msg_sibling', 'msg_selected'].map((id) => ({
        id,
        userId,
        identifier: 'lobe-agent',
        apiName: 'createTodos',
        toolCallId: 'inline',
        state: { status: 'completed', todos: { items: [{ status: 'todo', text: id }] } },
      })),
    );
    const { batch } = await start({ appContext: { topicId }, parentMessageId: parentId });
    const [updated] = await batch(begin);
    expect(updated.state.todos.items).toEqual([{ text: 'msg_selected', status: 'processing' }]);
  });
});
