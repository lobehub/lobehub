// @vitest-environment node
import { goOperationId, isGoOperation } from '@lobechat/const/operationId';
import { channelRunMetadata, RequestTrigger, ThreadType } from '@lobechat/types';
import { and, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { areHostKeysInAgentRuntimeRedis } from '@/business/server/agent-run/agentRuntimeHostStore';
import {
  acquireAgentRunSlot,
  releaseAgentRunSlot,
} from '@/business/server/agent-run/runConcurrency';
import {
  holdAgentRunFee,
  rebindAgentRunFee,
  releaseAgentRunFee,
} from '@/business/server/agent-run/runFee';
import { finishAgentRunMeter, startAgentRunMeter } from '@/business/server/agent-run/runMeter';
import { getTestDB } from '@/database/core/getTestDB';
import { TaskModel } from '@/database/models/task';
import { TopicModel } from '@/database/models/topic';
import {
  agentOperations,
  agents,
  agentShares,
  messages,
  threads,
  topics,
  users,
  verifyRuns,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { registerGoEngine } from '@/database/utils/agentEngine';
import { branchHead } from '@/database/utils/turnBranch';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { enqueueAgentSignalSourceEvent } from '@/server/services/agentSignal';
import { AiAgentService } from '@/server/services/aiAgent';
import { TopicStartReservationError } from '@/server/services/aiAgent/topicStartReservation';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import {
  createHostStores,
  ENGINE_REDIS,
  hasEngineRedis,
} from '@/server/services/redis/agentRuntimeHost';
import { useCountedTopics } from '@/server/utils/agentRuntimeHostObservation.testHelper';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { childKey, commandKey } from '../identity';
import { isGoReachable } from '../turn/reach';
import { endUnstarted } from '../turn/unstarted';
import { wasAccepted } from './command';
import { launch } from './launch';

const userId = 'user_start_accept';
const otherId = 'user_start_other';
const agentId = 'agt_start_accept';
const topicId = 'tpc_start_accept';
const { deployment } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    deployment: {
      AGENT_RUNTIME_DEPLOYMENT_ID: 'test',
      AGENT_RUNTIME_GATEWAY_URL: 'http://127.0.0.1:9',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://127.0.0.1:9',
    },
  };
});
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => deployment,
  requireGoAgentRuntimeDeployment: () => deployment,
}));
vi.mock('@/business/server/agent-share/runtime', async () =>
  (await import('./shareSlot.testHelper')).shareRuntimeSlot(),
);
vi.mock('@/business/server/agent-run/agentRuntimeHostStore', { spy: true });
vi.mock('@/server/services/redis/agentRuntimeHost', async (original) => ({
  ...(await original<object>()),
  hasEngineRedis: vi.fn(() => false),
}));
vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  settleAgentRunFee: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runMeter', { spy: true });
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', async (original) => ({
  ...(await original<object>()),
  resolveProviderRelay: vi.fn(),
}));
vi.mock('@/server/services/agentSignal', () => ({
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(function () {}) }));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  afterUnscoped: vi.fn(),
}));
vi.mock('../turn/reach', async (original) => ({
  ...(await original<object>()),
  isGoReachable: vi.fn(async () => true),
}));
vi.mock('./launch', async (original) => ({ ...(await original<object>()), launch: vi.fn() }));

const db = await getTestDB();
const base = {
  agentId,
  clientCapabilities: ['go-v1'],
  commandId: 'command-1',
  interactiveStart: true,
  prompt: 'Hello',
  trigger: RequestTrigger.Chat,
};
const send = (
  extra: Partial<InternalExecAgentParams> = {},
  options: { includeShareVisitor?: boolean; sender?: string; workspaceId?: string } = {},
) => new AiAgentService(db, options.sender ?? userId, options).execAgent({ ...base, ...extra });
/** How a share or a channel sends on behalf of its sender. */
const forSender = { includeShareVisitor: true };
const inTopic = { appContext: { topicId } };
const bindTopic = (extra: Partial<typeof topics.$inferInsert> = {}) =>
  db.insert(topics).values({
    agentId,
    id: topicId,
    metadata: { harness: 'go-v1' },
    userId,
    ...extra,
  });
const operations = () =>
  db
    .select()
    .from(agentOperations)
    .where(inArray(agentOperations.userId, [userId, otherId]));
const operationOf = async (id: string) =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, id)))[0];
const finish = (id: string) =>
  db.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, id));
const park = (id: string) =>
  db.update(agentOperations).set({ status: 'waiting_for_human' }).where(eq(agentOperations.id, id));
const messagesOf = (topic: string) =>
  db.select().from(messages).where(eq(messages.topicId, topic)).orderBy(messages.createdAt);
const topicOf = async (id: string) => (await db.select().from(topics).where(eq(topics.id, id)))[0];
/** Runs what the request left for after its response. */
const settle = async () => {
  for (const [work] of vi.mocked(afterUnscoped).mock.calls.splice(0)) await work();
};
const nothingWritten = async () => {
  expect(await operations()).toEqual([]);
  for (const table of [topics, messages, threads])
    expect(await db.select({ id: table.id }).from(table).where(eq(table.userId, userId))).toEqual(
      [],
    );
};

registerGoEngine(() => true);
const counted = useCountedTopics();
beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values([{ id: userId }, { id: otherId }]);
  await db.insert(agents).values({
    chatConfig: { newTopicHarness: 'go-v1' },
    id: agentId,
    model: 'gpt-4o',
    provider: 'openai',
    userId,
  });
});
afterEach(async () => {
  await db.delete(agentOperations).where(inArray(agentOperations.userId, [userId, otherId]));
  await db.delete(users).where(inArray(users.id, [userId, otherId]));
});

describe('an accepted turn', () => {
  it('has its messages, its operation and the mark on the topic before the engine hears of it', async () => {
    const result = await send({
      clientIds: { assistantMessageId: 'msg_start_reply', userMessageId: 'msg_start_question' },
      clientIp: '192.0.2.1',
      hooks: [
        { handler: async () => {}, id: 'local', type: 'onComplete' },
        {
          handler: async () => {},
          id: 'remote',
          type: 'onComplete',
          webhook: { url: '/api/agent/webhooks/test' },
        },
      ],
      maxSteps: 7,
      timeLimitMs: 60_000,
      userAgent: 'test-agent/1',
    } as never);
    expect(result).toMatchObject({
      assistantMessageId: 'msg_start_reply',
      autoStarted: true,
      engine: 'go-v1',
      success: true,
      userMessageId: 'msg_start_question',
    });
    const operation = await operationOf(result.operationId);
    expect(operation).toMatchObject({
      agentId,
      appContext: { sourceMessageId: 'msg_start_question' },
      maxSteps: 7,
      metadata: {
        _hooks: [{ id: 'remote', type: 'onComplete' }],
        clientIp: '192.0.2.1',
        lineage: { rootAgentId: agentId },
        turn: {
          assistantMessageId: 'msg_start_reply',
          billingAgentId: agentId,
          deploymentId: 'test',
          generation: 1,
        },
        timeLimit: { timeoutMs: 60_000 },
        userAgent: 'test-agent/1',
      },
      model: 'gpt-4o',
      provider: 'openai',
      status: 'running',
      topicId: result.topicId,
      trigger: RequestTrigger.Chat,
    });
    expect((operation.metadata as any)._hooks).toHaveLength(1);
    const topic = await topicOf(result.topicId);
    expect(topic).toMatchObject({
      metadata: {
        harness: 'go-v1',
        runningOperation: { engine: 'go-v1', generation: 1, operationId: result.operationId },
      },
      status: 'running',
    });
    expect((await branchHead(db, { userId }, result.topicId))?.activeTurnId).toBe(
      result.operationId,
    );
    expect((await messagesOf(result.topicId)).map(({ id, role }) => [id, role])).toEqual([
      ['msg_start_question', 'user'],
      ['msg_start_reply', 'assistant'],
    ]);

    expect(launch).not.toHaveBeenCalled();
    await settle();
    // What was read while the rows were written still answers afterwards.
    const [[event, , facts]] = vi.mocked(enqueueAgentSignalSourceEvent).mock.calls;
    expect(event).toMatchObject({ sourceId: 'msg_start_question' });
    await expect(facts?.userPreference).resolves.not.toThrow();
    expect(launch).toHaveBeenCalledOnce();
    expect(vi.mocked(launch).mock.calls[0][2].id).toBe(result.operationId);
  });

  it('answers a repeated command with the first result, whatever the agent became', async () => {
    const first = await send();
    await db
      .update(agents)
      .set({ chatConfig: { newTopicHarness: 'legacy' } })
      .where(eq(agents.id, agentId));
    expect(await send()).toEqual(first);
    await expect(send({ prompt: 'Something else' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await operations()).toHaveLength(1);
    expect(await messagesOf(first.topicId)).toHaveLength(2);
    expect(holdAgentRunFee).toHaveBeenCalledOnce();
    expect(acquireAgentRunSlot).toHaveBeenCalledOnce();
    await settle();
    expect(launch).toHaveBeenCalledOnce();
  });

  it('counts the topic it opened, and nothing for a request that opens none', async () => {
    const first = await send();
    // Whatever would be decided about a new topic meanwhile.
    vi.mocked(resolveProviderRelay).mockResolvedValueOnce({} as never);
    expect(await send()).toEqual(first);
    await expect(send({ prompt: 'Something else' })).rejects.toMatchObject({ code: 'CONFLICT' });
    vi.mocked(acquireAgentRunSlot).mockResolvedValueOnce({ acquired: false } as never);
    await expect(send({ commandId: 'refused' })).rejects.toThrow();
    expect(counted).toEqual(['chosen']);
  });

  it('starts another turn for a request that cannot be repeated', async () => {
    await bindTopic();
    const first = await send({ ...inTopic, commandId: undefined });
    await finish(first.operationId);
    const second = await send({ ...inTopic, commandId: undefined });
    expect(second.operationId).not.toBe(first.operationId);
    expect((await operationOf(second.operationId)).metadata).toMatchObject({
      turn: { generation: 2 },
    });
  });

  it('keeps the visitor of a share and who pays for the turn', async () => {
    const [{ shareId }] = await db
      .insert(agentShares)
      .values({ agentId, visibility: 'link' })
      .returning({ shareId: agentShares.id });
    await bindTopic({ senderId: otherId, trigger: RequestTrigger.AgentShare });
    const shareGate = {
      agentId,
      canUseDevice: true,
      shareConfig: {},
      shareId,
      visitorUserId: otherId,
    };
    const { operationId } = await send(
      { ...inTopic, shareGate, trigger: RequestTrigger.AgentShare } as never,
      forSender,
    );
    expect((await operationOf(operationId)).metadata).toMatchObject({
      turn: {
        agentShare: { agentId, canUseDevice: true, shareId, visitorUserId: otherId },
        billingAgentId: agentId,
        followUpSettings: { userInterventionConfig: { approvalMode: 'manual' } },
      },
    });
    // The conversation of a visitor is no conversation of the owner.
    await finish(operationId);
    await expect(send({ ...inTopic, commandId: 'owner' })).rejects.toThrow('Topic not found');
  });

  it('remembers which queued messages it delivers', async () => {
    await bindTopic();
    const queued: Partial<InternalExecAgentParams> = {
      ...inTopic,
      clientCapabilities: undefined,
      clientIds: { assistantMessageId: 'msg_queued_reply', userMessageId: 'msg_queued' },
      commandId: undefined,
      interactiveStart: false,
      legacySteerDelivery: true,
      queuedEntryIds: ['entry-1'],
    };
    const first = await send(queued);
    // The queue may deliver again after a lost answer.
    expect((await send(queued)).operationId).toBe(first.operationId);
    const [question] = await messagesOf(topicId);
    expect(question.metadata).toMatchObject({ turnLink: { queuedEntryIds: ['entry-1'] } });
  });

  it('ends the turn if its caller fails before the engine gets it', async () => {
    const created = vi.fn(async () => {
      throw new Error('The caller gave up.');
    });
    const steps: string[] = [];
    vi.mocked(startAgentRunMeter).mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      steps.push('started');
    });
    vi.mocked(finishAgentRunMeter).mockImplementationOnce(async () => void steps.push('finished'));
    await expect(send({ onOperationCreated: created })).rejects.toThrow('The caller gave up.');
    const [operation] = await operations();
    expect(created).toHaveBeenCalledWith(operation.id);
    expect(operation.status).toBe('error');
    expect((await topicOf(operation.topicId!)).metadata?.runningOperation ?? null).toBeNull();
    // It was measured from its start, and that is over as well.
    expect(steps).toEqual(['started', 'finished']);
    expect(finishAgentRunMeter).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: operation.id, reason: 'error', userId }),
    );
    await settle();
    expect(launch).not.toHaveBeenCalled();
  });

  it('is measured before the engine gets it, and runs without the meter as well', async () => {
    const steps: string[] = [];
    vi.mocked(startAgentRunMeter).mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      steps.push('measured');
      throw new Error('The meter is down.');
    });
    vi.mocked(launch).mockImplementationOnce(async () => void steps.push('launched'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { operationId, topicId: topic } = await send({ trigger: RequestTrigger.Cli });
    await settle();
    expect(steps).toEqual(['measured', 'launched']);
    expect(errors).toHaveBeenCalledOnce();
    expect(startAgentRunMeter).toHaveBeenCalledExactlyOnceWith({
      agentId,
      model: 'gpt-4o',
      operationId,
      parentOperationId: null,
      provider: 'openai',
      runtime: 'server',
      taskId: null,
      topicId: topic,
      trigger: RequestTrigger.Cli,
      userId,
    });
    errors.mockRestore();
  });

  it('has the plan its task is accepted by before the engine gets it', async () => {
    const task = await new TaskModel(db, userId).create({
      assigneeAgentId: agentId,
      config: { verify: { enabled: true } },
      instruction: 'Build it',
      name: 'Build',
    } as never);
    const plans = (operationId: string) =>
      db.select().from(verifyRuns).where(eq(verifyRuns.operationId, operationId));
    let planned: Awaited<ReturnType<typeof plans>> = [];
    vi.mocked(launch).mockImplementationOnce(async (_db, _deployment, { id }) => {
      planned = await plans(id);
    });
    await send({ taskId: task.id, trigger: RequestTrigger.Task });
    await settle();
    expect(planned).toMatchObject([{ planConfirmedAt: expect.any(Date) }]);
  });

  it.each([
    ['1', 'full'],
    ['0', 'off'],
  ])('says whether it leaves a trace (setting %s)', async (setting, tracePolicy) => {
    vi.stubEnv('ENABLE_AGENT_S3_TRACING', setting);
    const { operationId } = await send();
    vi.unstubAllEnvs();
    expect((await operationOf(operationId)).metadata?.turn).toMatchObject({ tracePolicy });
  });
});

describe('where the keys of a turn are', () => {
  const markOf = async (id: string) =>
    ((await operationOf(id)).metadata?.turn as { hostStore?: string }).hostStore;
  const settings = (known: boolean, on: boolean) => {
    vi.mocked(hasEngineRedis).mockReturnValue(known);
    vi.mocked(areHostKeysInAgentRuntimeRedis).mockResolvedValue(on);
  };
  afterEach(() => {
    vi.mocked(hasEngineRedis).mockReset().mockReturnValue(false);
    vi.mocked(areHostKeysInAgentRuntimeRedis).mockReset().mockResolvedValue(false);
  });

  it.each([
    ['only when it is turned on and this server has that Redis', true, true, ENGINE_REDIS],
    ['nothing without that Redis', false, true, undefined],
    ['nothing while it is turned off', true, false, undefined],
  ])('is said on its row: %s', async (_name, known, on, mark) => {
    settings(known, on);
    const { operationId } = await send();
    expect(await markOf(operationId)).toBe(mark);
    expect('hostStore' in ((await operationOf(operationId)).metadata!.turn as object)).toBe(!!mark);
  });

  it.each([true, false])(
    'stays what it was for a request that is repeated after the switch (from %s)',
    async (on) => {
      settings(true, on);
      const { operationId } = await send();
      settings(true, !on);
      expect((await send()).operationId).toBe(operationId);
      expect(await markOf(operationId)).toBe(on ? ENGINE_REDIS : undefined);
    },
  );

  it.each([true, false])('is that of its parent, whatever the switch says (%s)', async (on) => {
    await bindTopic();
    settings(true, on);
    let { operationId: parent } = await send(inTopic);
    settings(true, !on);
    // What it starts starts something as well.
    for (const dispatchId of ['dsp_1', 'dsp_2']) {
      const threadId = `thd_${dispatchId}`;
      await db.insert(threads).values({ id: threadId, topicId, type: 'isolation', userId });
      ({ operationId: parent } = await send({
        appContext: { isolationThread: true, isSubAgent: true, threadId, topicId },
        commandId: undefined,
        interactiveStart: false,
        parentOperationId: parent,
        turnSource: {
          dispatchId,
          key: childKey(dispatchId),
          kind: 'child' as const,
          parentTurn: parent,
          sourceId: dispatchId,
        },
      }));
      expect(await markOf(parent)).toBe(on ? ENGINE_REDIS : undefined);
    }
  });
});

describe('the ID of a turn', () => {
  const store = createHostStores('test').main;
  const key = commandKey({ userId }, base.commandId);
  const name = `turn:name:${key}` as const;
  const at = Date.now() - 60_000;

  it('says when it was accepted, for which agent and in which topic', async () => {
    for (const extra of [{}, { clientIds: { topicId: 'tpc_start_own' }, commandId: 'command-2' }]) {
      const { operationId, topicId: opened } = await send(extra);
      const [, time] = operationId.split('_');
      expect(operationId).toMatch(new RegExp(`^op_\\d{13}_${agentId}_${opened}_go_[\\da-f]{32}$`));
      const { createdAt } = await operationOf(operationId);
      expect(Math.abs(createdAt.getTime() - Number(time))).toBeLessThan(30_000);
    }
    expect(await topicOf('tpc_start_own')).toBeDefined();
  });

  it('stays the same for a request that is repeated after the turn ended', async () => {
    const first = await send();
    await settle();
    await finish(first.operationId);
    expect(await store.get(name)).toBeNull();
    expect(await wasAccepted({ db, userId }, base.commandId)).toBe(true);
    expect(await wasAccepted({ db, userId: otherId }, base.commandId)).toBe(false);
    vi.setSystemTime(Date.now() + 86_400_000);
    try {
      expect(await send()).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
    expect(await operations()).toHaveLength(1);
    expect(holdAgentRunFee).toHaveBeenCalledOnce();
  });

  // The process died between naming the turn and storing it.
  it('is taken over from a request that never came to an end', async () => {
    await store.setNew(name, JSON.stringify({ at, topicId: 'tpc_start_kept' }), 60_000);
    const { operationId, topicId: opened } = await send();
    expect([operationId, opened]).toEqual([
      goOperationId({ agentId, at, digest: key, topicId: 'tpc_start_kept' }),
      'tpc_start_kept',
    ]);
    expect(vi.mocked(rebindAgentRunFee).mock.calls[0]).toContain(operationId);
    expect(await store.get(name)).toBeNull();
  });

  it('is a new one after a request that failed', async () => {
    await expect(send({ fileIds: ['file_unknown'] })).rejects.toBeTruthy();
    expect(await store.get(name)).toBeNull();
  });

  it('is left to the request that chose it when another one fails', async () => {
    const chosen = JSON.stringify({ at, topicId: 'tpc_start_kept' });
    await store.setNew(name, chosen, 60_000);
    await expect(send({ fileIds: ['file_unknown'] })).rejects.toBeTruthy();
    expect(await store.get(name)).toBe(chosen);
    await store.delete(name);
  });

  it('stays the same after a turn the engine never got has failed', async () => {
    const first = await send();
    await endUnstarted(db, first.operationId, async () => {}, { failure: { message: 'away' } });
    expect(await operationOf(first.operationId)).toMatchObject({ status: 'error' });
    expect((await send()).operationId).toBe(first.operationId);
    expect(await operations()).toHaveLength(1);
  });

  it('does not need the store, and neither does starting one turn', async () => {
    const failed = new Error('Redis is away');
    for (const method of ['delete', 'get', 'setNew'] as const)
      vi.spyOn(store, method).mockRejectedValue(failed);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const first = await send();
      expect(await send()).toEqual(first);
      expect(await operations()).toHaveLength(1);
      expect(logged).toHaveBeenCalledWith(expect.any(String), failed);
    } finally {
      for (const method of ['delete', 'get', 'setNew'] as const)
        vi.mocked(store[method]).mockRestore();
      logged.mockRestore();
    }
  });
});

describe('a refused turn', () => {
  it('leaves nothing behind, and the same command may be sent again', async () => {
    await expect(send({ fileIds: ['file_unknown'] })).rejects.toBeTruthy();
    await nothingWritten();
    expect(startAgentRunMeter).not.toHaveBeenCalled();
    expect(releaseAgentRunFee).toHaveBeenCalledOnce();
    expect(releaseAgentRunSlot).toHaveBeenCalledOnce();
    await expect(send()).resolves.toMatchObject({ engine: 'go-v1' });
  });

  it.each([
    ['an answer to a card', { resumeApproval: { decision: 'approved' } }],
    ['an unusable revision', { historyRev: -1 }],
    ['an oversized command', { commandId: 'c'.repeat(513) }],
    ['a parent outside of any conversation', { parentMessageId: 'msg_unknown' }],
  ])('is refused before it costs anything: %s', async (_name, extra) => {
    await expect(send(extra as never)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await nothingWritten();
    if (!('parentMessageId' in extra)) expect(holdAgentRunFee).not.toHaveBeenCalled();
  });

  // A new conversation starts on the previous engine for these. See `runEngine.test.ts`.
  it.each([
    ['a second call to start it', { autoStart: false }, 'does not support the request'],
    [
      'tools its caller has to answer',
      { functionTools: [{ name: 'look' }], trigger: RequestTrigger.Api },
      'Tools of the caller',
    ],
    ['a graph', {}, 'Graph agents'],
  ])('does not run in a conversation of Go: %s', async (name, extra, message) => {
    await bindTopic();
    await db.insert(messages).values({ content: 'before', role: 'user', topicId, userId });
    if (name === 'a graph')
      await db
        .update(agents)
        .set({ agencyConfig: { enableGraphMode: true, graph: { nodes: [] } } as never })
        .where(eq(agents.id, agentId));
    const refused = await send({ ...inTopic, ...extra } as never).catch((error) => error);
    expect(refused).toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(refused.message).toContain(message);
    expect(await operations()).toEqual([]);
    expect(await messagesOf(topicId)).toHaveLength(1);
    expect((await topicOf(topicId)).metadata).toMatchObject({ harness: 'go-v1' });
    expect(holdAgentRunFee).not.toHaveBeenCalled();
  });

  describe('with a model that only a device of the user reaches', () => {
    const llmExecutor = {
      capabilities: ['llm_relay@1', 'llm_client_wait@1', 'go_llm_relay@1'],
      clientId: 'tab',
      providers: ['ollama'],
    };
    const executorOf = async (id: string) =>
      ((await operationOf(id)).metadata as any).turn.followUpSettings.llmExecutor;
    beforeEach(async () => {
      vi.mocked(resolveProviderRelay).mockResolvedValue({ runtimeProvider: 'ollama' });
      await bindTopic();
    });
    afterEach(() => void vi.mocked(resolveProviderRelay).mockReset());

    it('runs in a conversation of Go, and knows the client that calls it', async () => {
      const { operationId } = await send({ ...inTopic, llmExecutor });
      expect(isGoOperation(operationId)).toBe(true);
      expect(await executorOf(operationId)).toEqual(llmExecutor);
    });

    // The turn waits for a client then.
    it('is accepted while no client is there', async () => {
      const { operationId } = await send(inTopic);
      expect(isGoOperation(operationId)).toBe(true);
      expect(await executorOf(operationId)).toBeUndefined();
    });

    it('has a child ask the client of its parent, on the channel of the parent', async () => {
      const { operationId: parent } = await send({ ...inTopic, llmExecutor });
      const service = new AiAgentService(db, userId)['agentRuntimeService'];
      const inherited = { ...llmExecutor, channelOperationId: parent };
      expect(await service.resolveLlmExecutor(undefined, parent)).toEqual(inherited);
      // What the child declares itself comes first.
      const own = { ...llmExecutor, clientId: 'other' };
      expect(await service.resolveLlmExecutor(own, parent)).toEqual(own);
      const stranger = new AiAgentService(db, otherId)['agentRuntimeService'];
      expect(await stranger.resolveLlmExecutor(undefined, parent)).toBeUndefined();
      // The grandchild reaches the client where it listens, too.
      await db
        .update(agentOperations)
        .set({ metadata: { turn: { followUpSettings: { llmExecutor: inherited } } } as never })
        .where(eq(agentOperations.id, parent));
      expect(await service.resolveLlmExecutor(undefined, parent)).toEqual(inherited);
      await db
        .update(agentOperations)
        .set({
          metadata: {
            turn: {
              followUpSettings: {
                llmExecutor: {
                  ...inherited,
                  channelOperationId: 'op_1798459200000_agt_a_tpc_top_go_0123456789abcdef',
                },
              },
            },
          } as never,
        })
        .where(eq(agentOperations.id, parent));
      expect(await service.resolveLlmExecutor(undefined, parent)).toMatchObject({
        channelOperationId: 'op_1798459200000_agt_a_tpc_top_go_0123456789abcdef',
      });
    });
  });

  it('finds no topic that was deleted or belongs to someone else', async () => {
    await expect(send({ appContext: { topicId: 'tpc_missing' } })).rejects.toThrow(
      'Topic not found',
    );
    await bindTopic({ userId: otherId });
    await expect(send(inTopic)).rejects.toThrow('Topic not found');
    expect(await operations()).toEqual([]);
  });

  it('continues only from a message of its own conversation', async () => {
    await bindTopic();
    await db.insert(topics).values({ agentId, id: topicId + '_2', userId });
    await db.insert(messages).values([
      { content: 'here', id: 'msg_here', role: 'user', topicId, userId },
      { content: 'there', id: 'msg_there', role: 'user', topicId: topicId + '_2', userId },
    ]);
    await expect(send({ ...inTopic, parentMessageId: 'msg_there' })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await expect(send({ ...inTopic, parentMessageId: 'msg_here' })).resolves.toMatchObject({
      topicId,
    });
  });
});

describe('a conversation that is busy', () => {
  it('refuses a person at once and lets work of the server wait', async () => {
    await bindTopic();
    const first = await send(inTopic);
    await park(first.operationId);
    await expect(send({ ...inTopic, commandId: 'command-2' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const waiting = send({ ...inTopic, commandId: 'command-3', interactiveStart: undefined });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await operations()).toHaveLength(1);
    await finish(first.operationId);
    const second = await waiting;
    expect((await topicOf(topicId)).metadata?.runningOperation?.operationId).toBe(
      second.operationId,
    );
    // The refused one never held a fee, the waiting one held a single one.
    expect(holdAgentRunFee).toHaveBeenCalledTimes(2);
    expect(releaseAgentRunFee).not.toHaveBeenCalled();
  });

  it('is taken over from a turn of the same person, once that turn let go', async () => {
    await bindTopic();
    const first = await send(inTopic);
    const stop = vi
      .spyOn(AiAgentService.prototype, 'interruptTask')
      .mockImplementation(async ({ operationId }) => {
        setTimeout(async () => void (await finish(operationId!)), 150);
        return { success: true };
      });
    const second = await send({ ...inTopic, commandId: 'command-2' });
    expect(stop.mock.calls).toEqual([[{ operationId: first.operationId, topicId }]]);
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(userId, first.operationId);
    // It continues after everything the stopped turn wrote.
    const question = (await messagesOf(topicId)).find(({ id }) => id === second.userMessageId);
    expect(question?.parentId).toBe(first.assistantMessageId);
    stop.mockRestore();
  });

  describe('that a sender saw at a revision', () => {
    /** The way the Go engine stores the end of a turn. */
    const letGo = async (id: string) => {
      const { turnBranch, ...metadata } = (await topicOf(topicId)).metadata as Record<string, any>;
      if (turnBranch.activeTurnId !== id) return;
      const next = { ...turnBranch, activeTurnId: null, historyRev: turnBranch.historyRev + 1 };
      await db
        .update(topics)
        .set({ metadata: { ...metadata, turnBranch: next, runningOperation: null } as never })
        .where(eq(topics.id, topicId));
      await finish(id);
    };
    let first: string;
    let stop: MockInstance<AiAgentService['interruptTask']>;
    const stopped = () => stop.mock.calls.map(([{ operationId }]) => operationId);
    const revision = async () => (await branchHead(db, { userId }, topicId))!.historyRev;
    beforeEach(async () => {
      await bindTopic();
      ({ operationId: first } = await send(inTopic));
      stop = vi
        .spyOn(AiAgentService.prototype, 'interruptTask')
        .mockImplementation(async ({ operationId }) => {
          await letGo(operationId!);
          return { success: true };
        });
    });
    afterEach(() => stop.mockRestore());

    it('keeps its turn when the sender has not seen that one', async () => {
      const historyRev = (await revision()) - 1;
      await expect(send({ ...inTopic, commandId: 'command-2', historyRev })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      expect(stopped()).toEqual([]);
      expect((await operationOf(first)).status).toBe('running');
    });

    it('is taken over by who saw the turn, whose end is another revision', async () => {
      const historyRev = await revision();
      const second = await send({ ...inTopic, commandId: 'command-2', historyRev });
      expect(stopped()).toEqual([first]);
      expect(second.historyRev).toBe(historyRev + 2);
      // Nobody stopped a turn since, so one more revision is a change like any other.
      await letGo(second.operationId);
      await expect(
        send({ ...inTopic, commandId: 'command-3', historyRev: historyRev + 2 }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    });

    it('goes to one of two senders, and the other stops nothing of it', async () => {
      const request = { ...inTopic, historyRev: await revision(), replacesOperationId: first };
      let winner = '';
      stop.mockImplementationOnce(async () => {
        await letGo(first);
        const sent = await send({
          ...inTopic,
          commandId: 'command-2',
          historyRev: request.historyRev + 1,
        });
        winner = sent.operationId;
        return { success: true };
      });
      await expect(send({ ...request, commandId: 'command-3' })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      expect(stopped()).toEqual([first]);
      expect((await operationOf(winner)).status).toBe('running');
    });

    it('stays with the turn of a request that arrives twice', async () => {
      const request = { ...inTopic, commandId: 'command-2', replacesOperationId: first };
      let winner = '';
      stop.mockImplementationOnce(async () => {
        await letGo(first);
        winner = (await send({ ...request, replacesOperationId: undefined })).operationId;
        return { success: true };
      });
      const { operationId } = await send(request);
      expect(operationId).toBe(winner);
      expect(stopped()).toEqual([first]);
      expect((await operationOf(winner)).status).toBe('running');
    });
  });

  it('gives up waiting without a trace', { timeout: 20_000 }, async () => {
    await bindTopic();
    await send(inTopic);
    await expect(
      send({ ...inTopic, commandId: 'command-2', interactiveStart: undefined }),
    ).rejects.toBeInstanceOf(TopicStartReservationError);
    expect(await operations()).toHaveLength(1);
    expect(await messagesOf(topicId)).toHaveLength(2);
  });

  it('is only the thread or the main conversation a turn runs in', async () => {
    await bindTopic();
    const main = await send(inTopic);
    await finish(main.operationId);
    const appContext = {
      newThread: { sourceMessageId: main.assistantMessageId, type: ThreadType.Continuation },
      topicId,
    };
    const fork = await send({ appContext, commandId: 'fork' });
    expect(fork.createdThreadId).toBeTruthy();
    // A repeated fork does not open a second thread.
    expect(await send({ appContext, commandId: 'fork' })).toEqual(fork);
    expect(await db.select().from(threads).where(eq(threads.topicId, topicId))).toHaveLength(1);

    const inThread = { appContext: { threadId: fork.createdThreadId!, topicId } };
    await expect(send({ ...inThread, commandId: 'thread-2' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(send({ ...inTopic, commandId: 'main-2' })).resolves.toMatchObject({ topicId });
    await finish(fork.operationId);
    await expect(send({ ...inThread, commandId: 'thread-3' })).resolves.toMatchObject({ topicId });
  });

  it('does not open a thread below a message of another conversation', async () => {
    await bindTopic();
    await db.insert(topics).values({ agentId, id: topicId + '_2', userId });
    await db
      .insert(messages)
      .values({ content: 'there', id: 'msg_there', role: 'user', topicId: topicId + '_2', userId });
    await expect(
      send({
        appContext: {
          newThread: { sourceMessageId: 'msg_there', type: ThreadType.Continuation },
          topicId,
        },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await db.select().from(threads).where(eq(threads.topicId, topicId))).toEqual([]);
  });

  it('never stops the turn a late replacement already started', async () => {
    await bindTopic();
    const service = new AiAgentService(db, userId);
    const stop = vi.spyOn(service, 'interruptTask');
    const request = { ...base, ...inTopic };
    const first = await service.execAgent(request);
    await expect(
      service.execAgent({ ...request, replacesOperationId: first.operationId }),
    ).resolves.toMatchObject({ operationId: first.operationId });
    expect(stop).not.toHaveBeenCalled();
  });

  it('includes a run of the previous engine in a thread', async () => {
    await bindTopic();
    await db.insert(threads).values({ id: 'thd_start', topicId, type: 'continuation', userId });
    await db.insert(agentOperations).values({
      agentId,
      id: 'op_external',
      status: 'waiting_for_human',
      threadId: 'thd_start',
      topicId,
      userId,
    });
    const inThread = { appContext: { threadId: 'thd_start', topicId } };
    await expect(send(inThread)).rejects.toMatchObject({ code: 'CONFLICT' });
    await finish('op_external');
    await expect(send(inThread)).resolves.toMatchObject({ topicId });
  });
});

describe('a turn whose operation was written before', () => {
  const operationId = `op_1798459200000_agt_a_tpc_b_go_${'a'.repeat(32)}`;
  const reserved = {
    ...inTopic,
    commandId: `channel:${operationId}`,
    interactiveStart: false,
    reservedOperationId: operationId,
    trigger: 'channel',
  };
  const reserve = (extra: Partial<typeof agentOperations.$inferInsert> = {}) =>
    db.insert(agentOperations).values({
      agentId,
      id: operationId,
      metadata: channelRunMetadata({ requesterAuthored: false }),
      status: 'idle',
      topicId,
      trigger: 'channel',
      userId,
      ...extra,
    });

  it('answers the message that waited for its worktree', async () => {
    await bindTopic();
    const [userMessageId, assistantMessageId] = ['msg_accept_waiting', 'msg_accept_reserved'];
    await db
      .insert(messages)
      .values({ agentId, content: 'Hello', id: userMessageId, role: 'user', topicId, userId });
    await reserve({ metadata: { firstSendWorktree: { userMessageId } }, trigger: 'chat' });
    const result = await send({
      ...inTopic,
      interactiveStart: undefined,
      markTopicRunning: true,
      parentMessageId: userMessageId,
      persistedUserMessageId: userMessageId,
      reservedAssistantMessageId: assistantMessageId,
      reservedOperationId: operationId,
      suppressUserMessage: true,
      trigger: 'chat',
    });
    expect(result).toMatchObject({ assistantMessageId, operationId, userMessageId });
    expect(await operationOf(operationId)).toMatchObject({
      metadata: { firstSendWorktree: { userMessageId }, turn: { generation: 1 } },
      status: 'running',
    });
    const rows = await db.select().from(messages).where(eq(messages.topicId, topicId));
    expect(rows.map(({ id }) => id).toSorted()).toEqual([assistantMessageId, userMessageId]);
  });

  it('takes that operation, with what it already says', async () => {
    await bindTopic({ trigger: 'channel' });
    await reserve();
    const first = await send(reserved);
    expect(first.operationId).toBe(operationId);
    expect(await send(reserved)).toEqual(first);
    expect(await operationOf(operationId)).toMatchObject({
      metadata: { channelRun: { requesterAuthored: false }, turn: { generation: 1 } },
      status: 'running',
    });
    expect(holdAgentRunFee).toHaveBeenCalledOnce();
  });

  it('speaks for the sender the channel bound to it, and for nobody else', async () => {
    const channelBinding = {
      executionUserId: userId,
      kind: 'connected' as const,
      requesterId: otherId,
      version: 1 as const,
    };
    await bindTopic({ senderId: otherId, trigger: 'channel' });
    await reserve();
    // The request itself cannot claim to come from a sender.
    await expect(
      send({ ...reserved, appContext: { channelBinding, topicId } } as never),
    ).rejects.toThrow('Topic not found');
    await db
      .update(agentOperations)
      .set({ appContext: { channelBinding } })
      .where(eq(agentOperations.id, operationId));
    await expect(send(reserved, forSender)).resolves.toMatchObject({ operationId });
    expect((await operationOf(operationId)).appContext).toMatchObject({ channelBinding });

    // What it starts speaks for the same sender, and so does what that starts.
    let parentOperationId = operationId;
    for (const dispatchId of ['dsp_1', 'dsp_2']) {
      const threadId = `thd_${dispatchId}`;
      await db.insert(threads).values({ id: threadId, topicId, type: 'isolation', userId });
      const turnSource = {
        dispatchId,
        kind: 'child' as const,
        parentTurn: parentOperationId,
        sourceId: dispatchId,
        key: childKey(dispatchId),
      };
      ({ operationId: parentOperationId } = await send(
        {
          appContext: { isolationThread: true, isSubAgent: true, threadId, topicId },
          commandId: undefined,
          interactiveStart: false,
          turnSource,
          parentOperationId,
          trigger: 'channel',
        },
        forSender,
      ));
      expect((await operationOf(parentOperationId)).appContext).toMatchObject({ channelBinding });
    }
  });

  it('runs a shared agent under another trigger than the operation waited with', async () => {
    const [{ shareId }] = await db
      .insert(agentShares)
      .values({ agentId, visibility: 'link' })
      .returning({ shareId: agentShares.id });
    await bindTopic({ senderId: otherId, trigger: 'channel' });
    await reserve();
    const shareGate = {
      agentId,
      canUseDevice: true,
      shareConfig: {},
      shareId,
      visitorUserId: otherId,
    };
    await send({ ...reserved, shareGate, trigger: RequestTrigger.AgentShare } as never, forSender);
    expect(await operationOf(operationId)).toMatchObject({
      status: 'running',
      trigger: RequestTrigger.AgentShare,
    });
  });

  it('starts although the topic was switched back since, and leaves that choice', async () => {
    await bindTopic({ trigger: 'channel' });
    await reserve();
    const change = { at: new Date().toISOString(), by: userId, source: 'user' as const };
    await new TopicModel(db, userId).switchHarness(topicId, 'legacy', change);
    await expect(send(reserved)).resolves.toMatchObject({ operationId });
    const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
    expect(topic.metadata?.harnessUpgrade).toMatchObject({ to: 'legacy' });
    // The next round does not wait for an engine that is gone.
    vi.mocked(isGoReachable).mockResolvedValueOnce(false);
    const next = await send({ ...inTopic, commandId: 'next' });
    expect(isGoOperation(next.operationId)).toBe(false);
    expect(await operationOf(operationId)).toMatchObject({ status: 'interrupted' });
  });

  it.each([
    ['ended', { status: 'interrupted' }],
    ['belongs to another topic', { topicId: null }],
  ])('is refused when the operation %s', async (_name, extra) => {
    await bindTopic({ trigger: 'channel' });
    await reserve(extra as never);
    await expect(send(reserved)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await messagesOf(topicId)).toEqual([]);
  });

  it('keeps the operation for another try when the start fails', async () => {
    await bindTopic({ trigger: 'channel' });
    await reserve();
    await expect(send({ ...reserved, fileIds: ['file_unknown'] })).rejects.toBeTruthy();
    expect(await operationOf(operationId)).toMatchObject({ status: 'idle' });
    await expect(send(reserved)).resolves.toMatchObject({ operationId });
  });
});

describe('members of a workspace', () => {
  const workspaceId = 'ws_start_accept';
  beforeEach(async () => {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Test', primaryOwnerId: userId, slug: workspaceId });
    await db.insert(workspaceMembers).values([
      { role: 'owner', userId, workspaceId },
      { role: 'member', userId: otherId, workspaceId },
    ]);
    await db
      .update(agents)
      .set({ visibility: 'public', workspaceId })
      .where(eq(agents.id, agentId));
  });
  afterEach(() => db.delete(workspaces).where(eq(workspaces.id, workspaceId)));

  it('cannot answer for each other with the same command', async () => {
    const race = await Promise.allSettled([
      send({}, { workspaceId }),
      send({}, { sender: otherId, workspaceId }),
    ]);
    const winner = race.findIndex(({ status }) => status === 'fulfilled');
    expect(race.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(race[1 - winner]).toMatchObject({ reason: { code: 'CONFLICT' } });
    const [operation, ...rest] = await operations();
    expect(rest).toEqual([]);
    expect(operation.workspaceId).toBe(workspaceId);
    expect(
      await db
        .select()
        .from(messages)
        .where(and(eq(messages.workspaceId, workspaceId))),
    ).toHaveLength(2);
  });

  it('cannot start an agent that was taken away from them', async () => {
    await db.update(agents).set({ visibility: 'private' }).where(eq(agents.id, agentId));
    await expect(send({}, { sender: otherId, workspaceId })).rejects.toBeTruthy();
    expect(await operations()).toEqual([]);
  });
});
