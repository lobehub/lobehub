// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { SUB_AGENT_TIMEOUT_GRACE_MS } from '@lobechat/builtin-tool-lobe-agent';
import { isGoOperation } from '@lobechat/const/operationId';
import {
  type SignalRequest,
  SignalResponseSchema,
  SignalStatus,
} from '@lobechat/proto/agent-runtime/signal';
import { and, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { MessageModel } from '@/database/models/message';
import {
  agentOperations,
  agents,
  chatGroups,
  messagePlugins,
  messages,
  threads,
  topics,
  users,
} from '@/database/schemas';
import { AgentRuntimeService } from '@/server/services/agentRuntime';
import { DEFAULT_SUB_AGENT_MAX_STEPS } from '@/server/services/aiAgent/subAgentStepBudget';

import type { ChildParent } from '../host/children';
import type { HostOperation } from '../host/operation';
import { openAsk } from './ask';
import { childLauncher } from './children';

const userId = 'user_children';
const [agentId, memberId, externalId] = ['agt_children', 'agt_member', 'agt_external'];
const topicId = 'tpc_children';
const groupId = 'cg_children';
const parentId = `op_1798459200000_agt_a_tpc_b_go_${'a'.repeat(32)}`;
const key = 'b'.repeat(32);
/** The child the last call started, whose ID nobody knows before. */
let turnId = '';
const [answerId, callId] = ['msg_parent_answer', 'msg_parent_call'];
// Redis remembers what a call handed over, also between two runs of this file.
const dispatchId = `dispatch-${crypto.randomUUID()}`;
const { deployment, dispatchHeteroAgent, signal, watchdog } = vi.hoisted(() => {
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('REDIS_PREFIX', 'children-' + crypto.randomUUID());
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    deployment: {
      AGENT_RUNTIME_DEPLOYMENT_ID: 'children',
      AGENT_RUNTIME_GATEWAY_URL: 'http://127.0.0.1:9',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://127.0.0.1:9',
    },
    dispatchHeteroAgent: vi.fn(),
    signal: vi.fn(),
    watchdog: vi.fn(),
  };
});
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => deployment,
  requireGoAgentRuntimeDeployment: () => deployment,
}));
vi.mock('@/server/services/agentRuntime/AgentRuntimeService/runWatchdog', () => ({
  scheduleRunWatchdog: watchdog,
}));
vi.mock('@/server/services/aiAgent/pipeline/heteroDispatch', () => ({ dispatchHeteroAgent }));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(function () {}) }));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  afterUnscoped: vi.fn(),
}));
vi.mock('../turn/client', async (original) => ({
  ...(await original<object>()),
  turnClient: () => ({ getView: async () => ({ steers: [] }), signal }),
}));

const db = await getTestDB();
const children = childLauncher(db);
const operationOf = async (id: string) =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, id)))[0] as HostOperation;
const threadOf = async (id: string) =>
  (await db.select().from(threads).where(eq(threads.id, id)))[0];
const parentOf = async (): Promise<ChildParent> => ({
  dispatchId,
  operation: await operationOf(parentId),
  run: { tools: { enabledIds: [], knownIds: [] } },
});
const inheritedOf = async ({ ask }: { ask: string }) =>
  (await openAsk(deployment, turnId, ask)).inherited;
const childrenOfParent = () =>
  db.select().from(agentOperations).where(eq(agentOperations.parentOperationId, parentId));

const subAgent = {
  agentId,
  instruction: 'Look it up',
  parentMessageId: callId,
  parentOperationId: parentId,
  sourceToolCallId: 'call_1',
  title: 'Lookup',
  topicId,
  key,
};
const member = {
  agentId: memberId,
  anchorMessageId: callId,
  expectedMembers: 1,
  groupId,
  groupToolMessageId: callId,
  instruction: 'Speak',
  mode: 'in_group' as const,
  onComplete: 'resume' as const,
  parentOperationId: parentId,
  supervisorMessageId: answerId,
  topicId,
  key,
};
const start = async (
  extra: Partial<typeof subAgent> & { threadId?: string; timeout?: number } = {},
) => {
  const started = await children.startSubAgent({ ...subAgent, ...extra }, await parentOf());
  turnId = started.operationId || turnId;
  return started;
};
const join = async (extra: Partial<Record<keyof typeof member | 'timeout', unknown>> = {}) => {
  const joined = await children.startMember({ ...member, ...extra } as never, await parentOf());
  turnId = joined.operationId || turnId;
  return joined;
};

/** What the previous engine leaves behind when it dispatched an external agent. */
const dispatchExternal = async (_deps: unknown, context: any, input: any) => {
  const operationId = `op_external_${dispatchHeteroAgent.mock.calls.length}`;
  await db.insert(agentOperations).values({
    agentId: context.resolvedAgentId,
    id: operationId,
    metadata: { _hooks: input.hooks.map(({ id, type, webhook }: any) => ({ id, type, webhook })) },
    parentOperationId: input.parentOperationId,
    status: 'running',
    threadId: context.appContext.threadId,
    topicId: context.topicId,
    userId,
  });
  await input.onOperationCreated?.(operationId);
  return { assistantMessageId: 'msg_external', operationId, success: true };
};

beforeEach(async () => {
  vi.clearAllMocks();
  turnId = '';
  dispatchHeteroAgent.mockImplementation(dispatchExternal);
  signal.mockImplementation(async () =>
    create(SignalResponseSchema, { status: SignalStatus.ACCEPTED }),
  );
  await db.insert(users).values({ id: userId });
  const agent = { model: 'gpt-4o', provider: 'openai', userId };
  await db.insert(agents).values([
    { ...agent, id: agentId, slug: 'children-parent' },
    { ...agent, id: memberId, slug: 'children-member' },
    {
      ...agent,
      agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
      id: externalId,
      slug: 'children-external',
    },
  ]);
  await db.insert(chatGroups).values({ id: groupId, userId });
  await db.insert(topics).values({
    agentId,
    id: topicId,
    metadata: {
      harness: 'go-v1',
      turnBranch: {
        activeTurnId: parentId,
        generation: 1,
        historyRev: 1,
        id: 'branch',
        tailMessageId: null,
      },
      runningOperation: { assistantMessageId: answerId, engine: 'go-v1', operationId: parentId },
    } as never,
    userId,
  });
  await db.insert(agentOperations).values({
    agentId,
    chatGroupId: groupId,
    id: parentId,
    metadata: {
      turn: {
        assistantMessageId: answerId,
        followUpSettings: { acceptsFileWorks: true },
        generation: 1,
      },
    },
    status: 'running',
    topicId,
    trigger: 'cli',
    userId,
  });
  const model = new MessageModel(db, userId);
  const row = { agentId, content: '', topicId };
  await model.create({ ...row, role: 'assistant' }, answerId);
  await model.create(
    {
      ...row,
      parentId: answerId,
      plugin: { apiName: 'callSubAgent', identifier: 'lobe-agent' } as never,
      role: 'tool',
      tool_call_id: 'call_1',
    },
    callId,
  );
  await db
    .update(messages)
    .set({ metadata: { turnAction: { dispatchId } } as never })
    .where(eq(messages.id, callId));
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(inArray(users.id, [userId]));
});

describe('a sub-agent', () => {
  it('is a turn in a thread of its own, linked to the call that started it', async () => {
    const before = Date.now();
    const started = await start({ timeout: 60_000 });
    expect(started).toMatchObject({ operationId: turnId, success: true });
    // Named after itself: its own start, agent and topic, not those of its parent.
    expect(isGoOperation(turnId)).toBe(true);
    const [, at] = turnId.split('_');
    expect(turnId).toBe(`op_${at}_${agentId}_${topicId}_go_${key}`);
    expect(Number(at)).toBeGreaterThanOrEqual(before);
    expect(Number(at)).toBeLessThanOrEqual(Date.now());

    const child = await operationOf(turnId);
    expect(child).toMatchObject({
      agentId,
      maxSteps: DEFAULT_SUB_AGENT_MAX_STEPS,
      parentOperationId: parentId,
      status: 'running',
      threadId: started.threadId,
      topicId,
      trigger: 'cli',
    });
    const { lineage, turn, ...metadata } = child.metadata as any;
    expect(lineage).toMatchObject({
      isSubAgent: true,
      parentOperationId: parentId,
      progressAnchor: { parentOperationId: parentId, toolMessageId: callId },
      rootAgentId: agentId,
    });
    expect(turn).toMatchObject({
      billingAgentId: agentId,
      followUpSettings: { userInterventionConfig: { approvalMode: 'headless' } },
      parentDispatchId: dispatchId,
    });
    expect(await inheritedOf(turn)).toBeUndefined();
    // It wraps up by itself first, and is only stopped when that takes too long.
    expect(Date.parse(metadata.timeLimit.deadline)).toBeLessThan(before + 70_000);
    expect(turn.stopAtMs).toBeGreaterThanOrEqual(before + 60_000 + SUB_AGENT_TIMEOUT_GRACE_MS);
    expect(watchdog).not.toHaveBeenCalled();
    // Go hands the result to the parent and settles the thread.
    expect(metadata._hooks).toBeUndefined();
    expect(metadata.groupMemberBridge).toBeUndefined();

    expect(await threadOf(started.threadId)).toMatchObject({
      metadata: { operationId: turnId, sourceToolCallId: 'call_1' },
      sourceMessageId: callId,
      status: 'processing',
      title: 'Lookup',
    });
    const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
    expect(topic.metadata?.runningOperation).toMatchObject({ operationId: parentId });
    expect(topic.metadata?.runningOperation?.childOperations).toBeUndefined();
  });

  it('is started once, however often the call is sent', async () => {
    const first = await start();
    expect(await start()).toEqual(first);
    expect(await childrenOfParent()).toHaveLength(1);
    expect(await db.select().from(threads).where(eq(threads.topicId, topicId))).toHaveLength(1);
  });

  it('starts in the thread a lost try left behind', async () => {
    const { threadId } = await start();
    await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
    await db.delete(messages).where(eq(messages.threadId, threadId));
    expect(await start()).toMatchObject({ success: true, threadId });
    expect(await childrenOfParent()).toMatchObject([{ id: turnId, threadId }]);
  });

  it('goes on in its thread with another turn once it ended', async () => {
    const { threadId } = await start();
    await db.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, turnId));
    await db.update(threads).set({ status: 'completed' }).where(eq(threads.id, threadId));
    const first = turnId;
    const next = { key: 'c'.repeat(32), threadId };
    expect(await start(next)).toMatchObject({ success: true, threadId });
    const second = turnId;
    expect(second).not.toBe(first);
    expect((await threadOf(threadId)).metadata).toMatchObject({
      operationId: second,
      sourceToolCallId: 'call_1',
    });
    // The run found in the thread is its own, not one to hand the instruction to.
    expect(await start(next)).toMatchObject({ operationId: second, threadId });
    expect(signal).not.toHaveBeenCalled();
  });

  it.skipIf(!process.env.STEER_QUEUE_REAL_REDIS_URL)(
    'takes an instruction while it runs, and the same one only once',
    async () => {
      const { threadId } = await start();
      await db
        .update(agentOperations)
        .set({ metadata: { ...(await operationOf(turnId)).metadata, turn: { epoch: 1 } } })
        .where(eq(agentOperations.id, turnId));
      const again = { instruction: 'Hurry', threadId, key: 'd'.repeat(32) };
      expect(await start(again)).toMatchObject({ steered: true, success: true, threadId });
      // The first answer was lost, and the sub-agent ended with the message meanwhile.
      await db
        .update(agentOperations)
        .set({ status: 'done' })
        .where(eq(agentOperations.id, turnId));
      expect(await start(again)).toMatchObject({ steered: true, success: true, threadId });
      const steers = signal.mock.calls.map(([request]) => request as SignalRequest);
      expect(new Set(steers.map(({ signalId }) => signalId)).size).toBe(1);
      expect(steers[0]).toMatchObject({
        kind: { case: 'steer', value: { joinOnly: true, text: 'Hurry' } },
        turnId,
      });
      expect(await childrenOfParent()).toHaveLength(1);
    },
  );

  it('is stopped for its parent, and tells whether it ended by that', async () => {
    const { threadId } = await start();
    const cancel = async () =>
      children.cancelSubAgent({ agentId, threadId, topicId }, await parentOf());
    const endAs = (status: 'done' | 'interrupted') =>
      signal.mockImplementationOnce(async () => {
        // Go answers before the turn is over.
        setTimeout(async () => {
          await db.update(agentOperations).set({ status }).where(eq(agentOperations.id, turnId));
        }, 50);
        return create(SignalResponseSchema, { status: SignalStatus.ACCEPTED });
      });
    endAs('interrupted');
    expect(await cancel()).toMatchObject({
      operationId: turnId,
      status: 'cancelled',
      stopped: true,
    });
    expect(signal.mock.calls[0][0]).toMatchObject({ kind: { case: 'stop' }, turnId });

    expect(await cancel()).toMatchObject({ status: 'not_running' });
    await db
      .update(agentOperations)
      .set({ status: 'running' })
      .where(eq(agentOperations.id, turnId));
    // It had its answer before the stop arrived.
    endAs('done');
    expect(await cancel()).toMatchObject({ status: 'not_running' });
  });
});

describe('a member of a group', () => {
  it('speaks in the conversation of its supervisor', async () => {
    expect(await join()).toMatchObject({ operationId: turnId, started: true });
    const child = await operationOf(turnId);
    expect(child).toMatchObject({
      agentId: memberId,
      chatGroupId: groupId,
      parentOperationId: parentId,
      threadId: null,
    });
    const { groupMemberBridge, lineage, turn } = child.metadata as any;
    expect(groupMemberBridge).toMatchObject({
      anchorMessageId: callId,
      expectedMembers: 1,
      groupToolMessageId: callId,
      mode: 'in_group',
      onComplete: 'resume',
      parentOperationId: parentId,
    });
    expect(lineage).toMatchObject({ orchestrationRole: 'member', rootAgentId: agentId });
    expect(turn).toMatchObject({
      billingAgentId: agentId,
      parentDispatchId: dispatchId,
    });
    expect(turn.stopAtMs).toBeUndefined();
    // It streams to the client of its supervisor.
    expect(await inheritedOf(turn)).toMatchObject({ fileWorksAccepted: true });

    const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
    expect(topic.metadata?.runningOperation).toMatchObject({
      childOperations: [{ operationId: turnId, orchestrationRole: 'member' }],
      operationId: parentId,
    });
    // The instruction is only shown to the member.
    const written = await db
      .select()
      .from(messages)
      .where(and(eq(messages.topicId, topicId), eq(messages.agentId, memberId)));
    expect(written).toMatchObject([{ id: turn.assistantMessageId, parentId: answerId }]);
  });

  it('is stopped at its time limit when it has a thread of its own', async () => {
    const before = Date.now();
    const started = await join({ mode: 'isolated', timeout: 60_000 });
    expect(started.started).toBe(true);
    const child = await operationOf(turnId);
    expect(child.threadId).toBe(started.threadId);
    const { groupMemberBridge, turn, timeLimit } = child.metadata as any;
    expect(groupMemberBridge).toMatchObject({ mode: 'isolated', threadId: started.threadId });
    expect(turn.stopAtMs).toBeGreaterThanOrEqual(before + 60_000);
    expect(turn.stopAtMs).toBeLessThan(before + 90_000);
    // It is not asked to wrap up.
    expect(timeLimit).toBeUndefined();
    expect(watchdog).not.toHaveBeenCalled();
    expect(await join({ mode: 'isolated' })).toEqual(started);
  });
});

describe('an external agent', () => {
  const runtime = () => new AgentRuntimeService(db, userId);
  /** Delivers the end the way the queue does, with what the dispatch stored. */
  const end = async (operationId: string, reason = 'done') => {
    const hooks = (await operationOf(operationId)).metadata?._hooks as any[];
    const { webhook } = hooks.find(({ id }) => id.endsWith('-bridge'));
    const params = { ...webhook.body, operationId, reason };
    return webhook.url.endsWith('group-member-callback')
      ? runtime().completeGroupActionMember(params)
      : runtime().completeSubAgentBridge(params);
  };
  const answer = (threadId: string) =>
    new MessageModel(db, userId).create({
      agentId: externalId,
      content: 'Found it',
      role: 'assistant',
      threadId,
      topicId,
    });

  it('runs on the previous path as a sub-agent, and is started once', async () => {
    const started = await start({ agentId: externalId, timeout: 60_000 });
    expect(started).toMatchObject({ operationId: 'op_external_1', success: true });
    const [, context, input] = dispatchHeteroAgent.mock.calls[0];
    expect(context.appContext).toMatchObject({ isolationThread: true, threadId: started.threadId });
    expect(input.parentOperationId).toBe(parentId);
    expect(input.hooks.map(({ id }: any) => id)).toEqual([
      'thread-metadata-update',
      'thread-completion',
      'sub-agent-bridge',
    ]);
    expect(await threadOf(started.threadId)).toMatchObject({
      metadata: { operationId: 'op_external_1', sourceToolCallId: 'call_1' },
      status: 'processing',
    });
    // The previous engine has its own way to end it in time.
    expect(watchdog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        delayMs: 60_000 + SUB_AGENT_TIMEOUT_GRACE_MS,
        operationId: 'op_external_1',
      }),
    );

    expect(await start({ agentId: externalId })).toMatchObject({
      operationId: 'op_external_1',
      success: true,
      threadId: started.threadId,
    });
    expect(dispatchHeteroAgent).toHaveBeenCalledOnce();
  });

  it('gives its answer to the call of the turn, which still holds the row', async () => {
    const { operationId, threadId } = await start({ agentId: externalId });
    await answer(threadId);
    await end(operationId);
    expect(signal).toHaveBeenCalledOnce();
    const request = signal.mock.calls[0][0] as SignalRequest;
    expect(request).toMatchObject({
      kind: {
        case: 'toolResult',
        value: {
          content: `Found it\n\n<sub_agent id="${threadId}" />`,
          dispatchId,
          success: true,
        },
      },
      signalId: `tool_result:child:${operationId}`,
      turnId: parentId,
    });
    const [plugin] = await db.select().from(messagePlugins).where(eq(messagePlugins.id, callId));
    expect(plugin.state).toBeNull();
  });

  it('tells the turn that it failed', async () => {
    const { operationId } = await start({ agentId: externalId });
    await end(operationId, 'error');
    const { content, stateJson } = signal.mock.calls[0][0].kind.value;
    expect(content).toContain('Sub-agent did not complete (error).');
    expect(JSON.parse(stateJson)).toMatchObject({ status: 'error' });
  });

  it('cannot be told to a turn that lost the call', async () => {
    const { operationId } = await start({ agentId: externalId });
    await db.delete(messages).where(eq(messages.id, callId));
    await expect(end(operationId)).rejects.toMatchObject({ reason: 'placeholder_gone' });
    expect(signal).not.toHaveBeenCalled();
  });

  it('joins a group on the previous path', async () => {
    const started = await join({ agentId: externalId });
    expect(started).toMatchObject({ operationId: 'op_external_1', started: true });
    const [, context, input] = dispatchHeteroAgent.mock.calls[0];
    expect(context.appContext).toMatchObject({ orchestrationRole: 'member', scope: 'group' });
    expect(input.topicStartOwnerOperationId).toBe(parentId);
    expect(await join({ agentId: externalId })).toMatchObject({
      operationId: 'op_external_1',
      started: true,
    });
    expect(dispatchHeteroAgent).toHaveBeenCalledOnce();

    await end('op_external_1');
    expect(signal.mock.calls[0][0].kind.value).toMatchObject({
      content: 'Agent member responded in the group.',
      dispatchId,
      success: true,
    });
  });
});

describe('stopping the call that started them', () => {
  const stop = async (...ids: string[]) =>
    children.stopStarted((await parentOf()).operation, ids.length ? ids : [dispatchId]);
  const stopped = () =>
    signal.mock.calls
      .map(([request]) => request as SignalRequest)
      .map(({ kind, signalId, turnId: id }) => [kind.case, id, signalId]);
  const end = (id: string) =>
    db.update(agentOperations).set({ status: 'interrupted' }).where(eq(agentOperations.id, id));

  it('stops the sub-agent of this call and no other, however often it is told', async () => {
    await start();
    await children.startSubAgent(
      { ...subAgent, title: 'Other', key: 'c'.repeat(32) },
      { ...(await parentOf()), dispatchId: `${dispatchId}-other` },
    );
    await stop();
    await stop();
    expect(stopped()).toEqual([1, 2].map(() => ['stop', turnId, `stop:${turnId}`]));

    signal.mockClear();
    await end(turnId);
    await stop();
    await stop('dispatch-of-a-tool');
    expect(signal).not.toHaveBeenCalled();
  });

  it('stops every member of a group action', async () => {
    const { operationId: first } = await join();
    const { operationId: second } = await join({ agentId, key: 'd'.repeat(32) });
    await stop();
    expect(
      stopped()
        .map(([, id]) => id)
        .sort(),
    ).toEqual([first, second].sort());
  });

  it('is told again while Go cannot be reached', async () => {
    await start();
    signal.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await expect(stop()).rejects.toThrow();
  });

  it('stops an external agent the way the previous engine does', async () => {
    const { threadId } = await start({ agentId: externalId });
    // Its process is alive, and nothing confirms that it was stopped.
    await expect(stop()).rejects.toThrow('could not be stopped');
    expect(await threadOf(threadId)).toMatchObject({ status: 'processing' });

    // Nothing has kept it alive for long.
    await db
      .update(agentOperations)
      .set({ updatedAt: new Date(0) })
      .where(eq(agentOperations.id, 'op_external_1'));
    await stop();
    expect((await operationOf('op_external_1')).status).toBe('abandoned');
    expect(await threadOf(threadId)).toMatchObject({ status: 'cancel' });
    expect(signal).not.toHaveBeenCalled();
    await stop();
  });

  it('leaves an external agent another call started alone', async () => {
    await start({ agentId: externalId });
    await stop(`${dispatchId}-other`);
    expect((await operationOf('op_external_1')).status).toBe('running');
  });
});
