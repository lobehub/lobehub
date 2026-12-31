// @vitest-environment node
import type { WaitingRunSlotRun } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assertTopicNotQueuedForRunSlot,
  dispatchWaitingRunSlot,
  enqueueRunForSlot,
  isQueueableRunStart,
} from './runSlotQueue';

const mocks = vi.hoisted(() => ({
  acquireAgentRunSlot: vi.fn(),
  aiAgentServiceCtor: vi.fn(),
  assertCanUseWorkspaceAgent: vi.fn(),
  cancelRunSlotWaiter: vi.fn(),
  createTaskRunHooks: vi.fn(),
  execAgent: vi.fn(),
  findMessageById: vi.fn(),
  interruptTask: vi.fn(),
  isOperationInterrupted: vi.fn(),
  registerRunSlotWaiter: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  reopen: vi.fn(),
  resolveOwnableRun: vi.fn(),
  setupTurn: vi.fn(),
  wakeQueuedRunTopic: vi.fn(),
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn(function () {
    return { findById: mocks.findMessageById };
  }),
}));

vi.mock('@/server/routers/lambda/_helpers/workspaceAgentGuard', () => ({
  assertCanUseWorkspaceAgent: mocks.assertCanUseWorkspaceAgent,
}));

vi.mock('@/server/services/agentRuntime/runSlots', () => ({
  acquireAgentRunSlot: mocks.acquireAgentRunSlot,
  cancelRunSlotWaiter: mocks.cancelRunSlotWaiter,
  registerRunSlotWaiter: mocks.registerRunSlotWaiter,
  releaseAgentRunSlot: mocks.releaseAgentRunSlot,
}));

vi.mock('@/server/services/agentRuntime/runSlotWake', () => ({
  topicQueueSlotHolder: (topicId: string) => `topic_queue:${topicId}`,
  WAITING_RUN_SLOT_RECHECK_MS: 15_000,
  wakeQueuedRunTopic: mocks.wakeQueuedRunTopic,
}));

vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn(function (...args: unknown[]) {
    mocks.aiAgentServiceCtor(...args);
    return {
      execAgent: mocks.execAgent,
      interruptTask: mocks.interruptTask,
      isOperationInterrupted: mocks.isOperationInterrupted,
    };
  }),
}));

vi.mock('@/server/services/task/runHooks', () => ({
  createTaskRunHooks: mocks.createTaskRunHooks,
}));

vi.mock('@/server/services/task/topicRun', () => ({
  TopicRunService: vi.fn(function () {
    return {
      reopen: mocks.reopen,
      resolveOwnableRun: mocks.resolveOwnableRun,
    };
  }),
}));

vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (fn: () => Promise<void>) => {
    void fn();
  },
}));

vi.mock('./turnSetup', () => ({
  setupTurn: mocks.setupTurn,
}));

describe('isQueueableRunStart', () => {
  it('allows a fresh interactive composer send', () => {
    expect(
      isQueueableRunStart({
        agentId: 'agt_1',
        interactiveStart: true,
        prompt: 'hello',
      }),
    ).toBe(true);
  });

  it('rejects continuations, steers, sub-agents, group members, shares, and reserved runs', () => {
    expect(isQueueableRunStart({ agentId: 'agt_1', prompt: 'hi' })).toBe(false);
    expect(
      isQueueableRunStart({ agentId: 'agt_1', interactiveStart: true, prompt: 'hi', resume: true }),
    ).toBe(false);
    expect(
      isQueueableRunStart({ agentId: 'agt_1', interactiveStart: true, prompt: 'hi', steer: true }),
    ).toBe(false);
    expect(
      isQueueableRunStart({
        agentId: 'agt_1',
        appContext: { isSubAgent: true },
        interactiveStart: true,
        prompt: 'hi',
      }),
    ).toBe(false);
    expect(
      isQueueableRunStart({
        agentId: 'agt_1',
        appContext: { threadId: 'thd_1' },
        interactiveStart: true,
        prompt: 'hi',
      }),
    ).toBe(false);
    expect(
      isQueueableRunStart({
        agentId: 'agt_1',
        appContext: { newThread: { type: 'standalone' } as any },
        interactiveStart: true,
        prompt: 'hi',
      }),
    ).toBe(false);
    expect(
      isQueueableRunStart({
        agentId: 'agt_1',
        appContext: { orchestrationRole: 'member' },
        interactiveStart: true,
        prompt: 'hi',
      }),
    ).toBe(false);
    expect(
      isQueueableRunStart({
        agentId: 'agt_1',
        interactiveStart: true,
        prompt: 'hi',
        reservedOperationId: 'op_ch_1',
      }),
    ).toBe(false);
  });
});

describe('enqueueRunForSlot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.setupTurn.mockResolvedValue({
      assistantMessageId: '',
      createdTopic: true,
      runAttachments: { fileIds: ['file_1'] },
      topicId: 'tpc_queued',
      userMessageId: 'msg_u1',
    });
    mocks.registerRunSlotWaiter.mockResolvedValue({ inFlight: 24, status: 'registered' });
    mocks.wakeQueuedRunTopic.mockResolvedValue(undefined);
  });

  it('persists the turn without an assistant placeholder, arms waiting_run_slot, and registers a waiter', async () => {
    const armScheduledRun = vi.fn().mockResolvedValue(undefined);
    const deps = {
      db: {} as any,
      messageModel: {} as any,
      topicModel: { armScheduledRun } as any,
      userId: 'u1',
      workspaceId: 'ws_1',
    } as any;

    const result = await enqueueRunForSlot(
      deps,
      {
        acceptsArtboardWorks: true,
        acceptsFileWorks: true,
        agentId: 'agt_1',
        appContext: {
          editingAgentId: 'agt_target',
          newThread: { type: 'standalone' } as any,
          scope: 'agent_builder',
          threadId: 'thd_new',
        },
        createdThreadId: 'thd_new',
        deviceId: 'dev_1',
        interactiveStart: true,
        localDeviceId: 'dev_local_1',
        maxLlmCalls: 30,
        maxSteps: 60,
        mentionedAgents: [{ id: 'agt_2', name: 'Fox' }],
        model: 'claude-sonnet-4',
        prompt: 'run this when a slot opens',
        provider: 'anthropic',
        sourceDeviceId: 'dev_src_1',
        trigger: RequestTrigger.Chat,
      },
      {
        agentConfig: { id: 'agt_1' } as any,
        resolvedAgentId: 'agt_1',
        runFacts: { userSettings: vi.fn().mockResolvedValue(undefined) } as any,
        runOwner: { userId: 'u1', workspaceId: 'ws_1' },
        throwIfExecutionAborted: async () => {},
      },
    );

    expect(mocks.setupTurn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        createdThreadId: 'thd_new',
        skipAssistantPlaceholder: true,
      }),
    );
    expect(armScheduledRun).toHaveBeenCalledWith(
      'tpc_queued',
      expect.objectContaining({
        acceptsArtboardWorks: true,
        acceptsFileWorks: true,
        agentId: 'agt_1',
        appContext: {
          editingAgentId: 'agt_target',
          scope: 'agent_builder',
          threadId: 'thd_new',
        },
        fileIds: ['file_1'],
        kind: 'waiting_run_slot',
        localDeviceId: 'dev_local_1',
        maxLlmCalls: 30,
        maxSteps: 60,
        mentionedAgents: [{ id: 'agt_2', name: 'Fox' }],
        model: 'claude-sonnet-4',
        provider: 'anthropic',
        requestedDeviceId: 'dev_1',
        scope: 'workspace',
        sourceDeviceId: 'dev_src_1',
        threadId: 'thd_new',
        userMessageId: 'msg_u1',
      }),
      { ifNotScheduled: true },
    );
    expect(mocks.registerRunSlotWaiter).toHaveBeenCalledWith(
      { userId: 'u1', workspaceId: 'ws_1' },
      'topic_queue:tpc_queued',
      expect.any(Date),
    );
    expect(result).toMatchObject({
      agentId: 'agt_1',
      assistantMessageId: '',
      autoStarted: false,
      createdThreadId: 'thd_new',
      operationId: '',
      status: 'queued',
      success: true,
      topicId: 'tpc_queued',
      userMessageId: 'msg_u1',
    });
  });

  it('refuses before persisting when the topic already has a scheduled turn', async () => {
    const armScheduledRun = vi.fn();
    const deps = {
      db: {} as any,
      messageModel: { deleteMessage: vi.fn() } as any,
      topicModel: { armScheduledRun } as any,
      userId: 'u1',
      workspaceId: 'ws_1',
    } as any;

    await expect(
      enqueueRunForSlot(
        deps,
        { agentId: 'agt_1', interactiveStart: true, prompt: 'second thread send' },
        {
          agentConfig: { id: 'agt_1' } as any,
          resolvedAgentId: 'agt_1',
          reusedTopic: { id: 'tpc_queued', status: 'scheduled' } as any,
          runFacts: { userSettings: vi.fn() } as any,
          runOwner: { userId: 'u1', workspaceId: 'ws_1' },
          throwIfExecutionAborted: async () => {},
        },
      ),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(mocks.setupTurn).not.toHaveBeenCalled();
    expect(armScheduledRun).not.toHaveBeenCalled();
  });

  it('rolls back the persisted user message if a concurrent turn armed the topic first', async () => {
    const armScheduledRun = vi.fn().mockResolvedValue(false);
    const deleteMessage = vi.fn().mockResolvedValue(undefined);
    const deps = {
      db: {} as any,
      messageModel: { deleteMessage } as any,
      topicModel: { armScheduledRun } as any,
      userId: 'u1',
      workspaceId: 'ws_1',
    } as any;

    await expect(
      enqueueRunForSlot(
        deps,
        { agentId: 'agt_1', interactiveStart: true, prompt: 'racing thread send' },
        {
          agentConfig: { id: 'agt_1' } as any,
          resolvedAgentId: 'agt_1',
          runFacts: { userSettings: vi.fn().mockResolvedValue(undefined) } as any,
          runOwner: { userId: 'u1', workspaceId: 'ws_1' },
          throwIfExecutionAborted: async () => {},
        },
      ),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(deleteMessage).toHaveBeenCalledWith('msg_u1');
    expect(mocks.registerRunSlotWaiter).not.toHaveBeenCalled();
  });
});

describe('dispatchWaitingRunSlot', () => {
  const baseRun: WaitingRunSlotRun = {
    acceptsArtboardWorks: true,
    acceptsFileWorks: true,
    appContext: { editingAgentId: 'agt_target', scope: 'agent_builder' },
    createdAt: '2026-12-29T10:00:00.000Z',
    kind: 'waiting_run_slot',
    localDeviceId: 'dev_local_1',
    maxLlmCalls: 30,
    maxSteps: 60,
    mentionedAgents: [{ id: 'agt_2', name: 'Fox' }],
    model: 'claude-sonnet-4',
    provider: 'anthropic',
    runAt: '2026-12-29T10:00:15.000Z',
    scope: 'workspace',
    sourceDeviceId: 'dev_src_1',
    threadId: 'thd_1',
    updatedAt: '2026-12-29T10:00:00.000Z',
    userMessageId: 'msg_u1',
  };
  const topic = { agentId: 'agt_1', id: 'tpc_1', userId: 'u1' };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findMessageById.mockResolvedValue({
      content: 'hello from queue',
      id: 'msg_u1',
      role: 'user',
      topicId: 'tpc_1',
      userId: 'u1',
    });
    mocks.assertCanUseWorkspaceAgent.mockResolvedValue(undefined);
    mocks.cancelRunSlotWaiter.mockResolvedValue(undefined);
    mocks.createTaskRunHooks.mockReturnValue([{ id: 'task-hook' }]);
    mocks.interruptTask.mockResolvedValue({ success: true });
    mocks.isOperationInterrupted.mockResolvedValue(false);
    mocks.releaseAgentRunSlot.mockResolvedValue(undefined);
    mocks.reopen.mockResolvedValue('reopened');
    mocks.resolveOwnableRun.mockResolvedValue(undefined);
  });

  it('returns retryAt when slots are still full, preserving FIFO waitingSince', async () => {
    mocks.acquireAgentRunSlot.mockResolvedValue({ acquired: false, queueable: true });

    const res = await dispatchWaitingRunSlot(baseRun, {
      db: {} as any,
      topic,
      workspaceId: 'ws_1',
    });

    expect(mocks.acquireAgentRunSlot).toHaveBeenCalledWith({
      enforce: true,
      holderId: 'topic_queue:tpc_1',
      owner: { userId: 'u1', workspaceId: 'ws_1' },
      waitingSince: new Date('2026-12-29T10:00:00.000Z'),
    });
    expect(res.success).toBe(false);
    expect(res.retryAt).toBeTruthy();
    expect(mocks.execAgent).not.toHaveBeenCalled();
  });

  it('hands off the acquired slot to execAgent with suppressUserMessage', async () => {
    mocks.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    mocks.execAgent.mockResolvedValue({ success: true });

    const res = await dispatchWaitingRunSlot(baseRun, {
      db: {} as any,
      topic,
      workspaceId: 'ws_1',
    });

    expect(res).toEqual({ success: true });
    expect(mocks.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        acceptsArtboardWorks: true,
        acceptsFileWorks: true,
        agentId: 'agt_1',
        appContext: {
          editingAgentId: 'agt_target',
          scope: 'agent_builder',
          threadId: 'thd_1',
          topicId: 'tpc_1',
        },
        localDeviceId: 'dev_local_1',
        markTopicRunning: false,
        maxLlmCalls: 30,
        maxSteps: 60,
        mentionedAgents: [{ id: 'agt_2', name: 'Fox' }],
        model: 'claude-sonnet-4',
        parentMessageId: 'msg_u1',
        persistedUserMessageId: 'msg_u1',
        prompt: 'hello from queue',
        provider: 'anthropic',
        runSlotHolderId: 'topic_queue:tpc_1',
        sourceDeviceId: 'dev_src_1',
        suppressUserMessage: true,
        trigger: RequestTrigger.Chat,
      }),
    );
    expect(mocks.releaseAgentRunSlot).not.toHaveBeenCalled();
  });

  it('passes markTopicRunning: true for main-spine queued runs so topic flips off scheduled before gateway broadcast', async () => {
    mocks.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    mocks.execAgent.mockResolvedValue({ success: true });
    const { threadId: _omitted, ...mainSpineRun } = baseRun;

    const res = await dispatchWaitingRunSlot(mainSpineRun, {
      db: {} as any,
      topic,
      workspaceId: 'ws_1',
    });

    expect(res).toEqual({ success: true });
    expect(mocks.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agt_1',
        markTopicRunning: true,
      }),
    );
  });

  it('releases the acquired slot when execAgent throws so no slot leaks', async () => {
    mocks.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    mocks.execAgent.mockRejectedValue(new Error('boom'));

    await expect(
      dispatchWaitingRunSlot(baseRun, { db: {} as any, topic, workspaceId: 'ws_1' }),
    ).rejects.toThrow('boom');
    expect(mocks.releaseAgentRunSlot).toHaveBeenCalledWith(
      { userId: 'u1', workspaceId: 'ws_1' },
      'topic_queue:tpc_1',
    );
  });

  it('drops the waiter without retrying when the queued user message was deleted', async () => {
    mocks.findMessageById.mockResolvedValue(undefined);

    const res = await dispatchWaitingRunSlot(baseRun, {
      db: {} as any,
      topic,
      workspaceId: 'ws_1',
    });

    expect(res).toEqual({ success: false });
    expect(mocks.cancelRunSlotWaiter).toHaveBeenCalledWith(
      { userId: 'u1', workspaceId: 'ws_1' },
      'topic_queue:tpc_1',
    );
  });

  it('replays a shared-workspace turn as the submitting member and restores Task lifecycle wiring', async () => {
    mocks.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    mocks.resolveOwnableRun.mockResolvedValue({
      ownerUserId: 'task_owner',
      taskId: 'task_1',
      taskIdentifier: 'T-1',
    });
    mocks.execAgent.mockImplementation(async (params: any) => {
      await params.onOperationCreated?.('op_reopened');
      return { operationId: 'op_reopened', success: true };
    });

    const res = await dispatchWaitingRunSlot(
      { ...baseRun, agentId: 'agt_thread', requestedByUserId: 'member_b' },
      { db: {} as any, topic: { ...topic, userId: 'creator_a' }, workspaceId: 'ws_1' },
    );

    expect(res).toEqual({ success: true });
    expect(mocks.assertCanUseWorkspaceAgent).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agt_thread', userId: 'member_b', workspaceId: 'ws_1' }),
    );
    expect(mocks.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agt_thread' }),
    );
    expect(mocks.aiAgentServiceCtor).toHaveBeenCalledWith(expect.anything(), 'member_b', {
      workspaceId: 'ws_1',
    });
    expect(mocks.createTaskRunHooks).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'task_1',
        taskIdentifier: 'T-1',
        trigger: 'manual',
        userId: 'task_owner',
        workspaceId: 'ws_1',
      }),
    );
    expect(mocks.reopen).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op_reopened' }),
    );
  });
});

describe('assertTopicNotQueuedForRunSlot', () => {
  const queuedTopic = {
    metadata: {
      scheduledRun: {
        createdAt: '2026-12-29T10:00:00.000Z',
        kind: 'waiting_run_slot',
        runAt: '2026-12-29T10:00:15.000Z',
        scope: 'workspace',
        updatedAt: '2026-12-29T10:00:00.000Z',
        userMessageId: 'msg_queued',
      },
    },
    status: 'scheduled',
  };

  it('rejects a competing send into a topic with a waiting_run_slot turn', () => {
    expect(() => assertTopicNotQueuedForRunSlot(queuedTopic, {})).toThrowError(
      expect.objectContaining({ code: 'TOO_MANY_REQUESTS' }),
    );
  });

  it('allows the queued turn itself to replay', () => {
    expect(() =>
      assertTopicNotQueuedForRunSlot(queuedTopic, { persistedUserMessageId: 'msg_queued' }),
    ).not.toThrow();
  });

  it('allows sends into active topics', () => {
    expect(() =>
      assertTopicNotQueuedForRunSlot({ ...queuedTopic, status: 'active' }, {}),
    ).not.toThrow();
  });
});
