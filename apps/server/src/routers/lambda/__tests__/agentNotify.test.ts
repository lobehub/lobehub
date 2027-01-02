// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';

// serverDatabase middleware calls getServerDB(); stub it (our model mocks
// ignore the db handle anyway).
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

// RBAC middleware → pass-through.
vi.mock('@/business/server/trpc-middlewares/rbacPermission', () => ({
  withScopedPermission: vi.fn(function () {
    return (opts: any) => opts.next({ ctx: opts.ctx });
  }),
}));

const mockTopicFindById = vi.fn();
// The entry lookup goes through the visitor-excluding twin; by default it
// mirrors `findById` so the existing scenarios keep their single source of
// topic state.
const mockTopicFindOwnTopicById = vi.fn(function (...args: unknown[]) {
  return mockTopicFindById(...args);
});
const mockTopicSettleRunningOperation = vi.fn();
const mockTopicUpdateMetadata = vi.fn();
const mockTopicRemoveRunningOperationChild = vi.fn();
const mockMessageFindById = vi.fn();
const mockMessageUpdate = vi.fn();
const mockMessageCreate = vi.fn();
const mockExecAgent = vi.fn();
const mockOpFindById = vi.fn();
const mockOpTouchRunning = vi.fn();
const mockInstantiateVerifyPlan = vi.fn();

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn(function () {
    return { findById: mockOpFindById, touchRunning: mockOpTouchRunning };
  }),
}));
// Partial mock: keep the real runVerifyOnCompletion (CompletionLifecycle's gate
// imports it from this barrel) and only stub the start-side plan instantiation.
vi.mock('@/server/services/verify', async (orig) => ({
  ...(await (orig as () => Promise<Record<string, unknown>>)()),
  instantiateVerifyPlanOnStart: mockInstantiateVerifyPlan,
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn(function () {
    return {
      findById: mockTopicFindById,
      findOwnTopicById: mockTopicFindOwnTopicById,
      removeRunningOperationChild: mockTopicRemoveRunningOperationChild,
      settleRunningOperation: mockTopicSettleRunningOperation,
      updateMetadata: mockTopicUpdateMetadata,
    };
  }),
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn(function () {
    return {
      create: mockMessageCreate,
      findById: mockMessageFindById,
      update: mockMessageUpdate,
    };
  }),
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn(function () {
    return { execAgent: mockExecAgent };
  }),
}));

const mockPublishAgentRuntimeEnd = vi.fn();
const mockPublishStreamEvent = vi.fn();
vi.mock('@/server/modules/AgentRuntime/factory', async (orig) => ({
  ...(await (orig as () => Promise<Record<string, unknown>>)()),
  createStreamEventManager: vi.fn(function () {
    return {
      publishAgentRuntimeEnd: mockPublishAgentRuntimeEnd,
      publishStreamEvent: mockPublishStreamEvent,
    };
  }),
}));

// Imported after the mocks above are registered.
const { CompletionLifecycle } = await import('@/server/services/agentRuntime/CompletionLifecycle');
const { agentNotifyRouter } = await import('../agentNotify');

const OP = 'op-remote-1';
const TOPIC = 'topic-remote-1';
const FINAL_MSG_ID = 'msg-final';

const createCaller = () =>
  agentNotifyRouter.createCaller({ serverDB: {}, userId: 'user-1' } as any);

/** Register spy handlers on the real dispatcher (local mode → in-memory). */
const registerHooks = () => {
  const onComplete = vi.fn(async (_event: any) => {});
  const onError = vi.fn(async (_event: any) => {});
  const hooks: AgentHook[] = [
    { handler: onComplete, id: 'task-on-complete', type: 'onComplete' },
    { handler: onError, id: 'task-on-error', type: 'onError' },
  ];
  hookDispatcher.register(OP, hooks);
  return { onComplete, onError };
};

describe('agentNotifyRouter.notify — remote hetero terminal signal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Topic carries the seeded running operation (id + final-reply placeholder).
    mockTopicFindById.mockResolvedValue({
      agentId: 'agent-1',
      metadata: {
        runningOperation: {
          assistantMessageId: FINAL_MSG_ID,
          hooks: [{ id: 'task-on-complete', type: 'onComplete', webhook: { url: '/wh' } }],
          operationId: OP,
        },
      },
    });
    mockTopicSettleRunningOperation.mockResolvedValue({
      isRoot: true,
      status: 'settled',
      operation: {
        assistantMessageId: FINAL_MSG_ID,
        hooks: [{ id: 'task-on-complete', type: 'onComplete', webhook: { url: '/wh' } }],
        operationId: OP,
      },
    });
    // The placeholder message holds the agent's final reply (written in-place
    // by earlier `lh notify` calls).
    mockMessageFindById.mockResolvedValue({ content: 'the final reply', topicId: TOPIC });
    mockTopicUpdateMetadata.mockResolvedValue(undefined);
    mockTopicRemoveRunningOperationChild.mockResolvedValue(undefined);
    // Default: a non-task op so the plan-instantiation guard no-ops unless a
    // test opts into a task-bound op.
    mockOpFindById.mockResolvedValue({ parentOperationId: null, taskId: null });
    mockOpTouchRunning.mockResolvedValue(true);
    mockInstantiateVerifyPlan.mockResolvedValue(undefined);
  });

  afterEach(() => {
    hookDispatcher.unregister(OP);
  });

  // Visitor topics carry the creator's userId, so an ownership-only lookup
  // would let a creator-side caller append to or overwrite a visitor
  // transcript through this callback.
  it('rejects an agent-share visitor topic with NOT_FOUND before any write', async () => {
    mockTopicFindOwnTopicById.mockResolvedValueOnce(undefined);

    await expect(
      createCaller().notify({
        content: 'hi',
        messageId: 'msg-1',
        role: 'assistant',
        topicId: TOPIC,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(mockMessageUpdate).not.toHaveBeenCalled();
    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(mockExecAgent).not.toHaveBeenCalled();
  });

  it('empty done signal finalizes success AND carries the final reply into the hooks', async () => {
    const { onComplete, onError } = registerHooks();

    await createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC });

    // Stream closed as success.
    expect(mockPublishAgentRuntimeEnd).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: OP, reason: 'success' }),
    );

    // onComplete fired (fire-and-forget) with the reloaded final reply — the
    // regression guard: an empty done signal must still pass the placeholder id
    // so lastAssistantContent isn't undefined (else bot reply + handoff/review/
    // brief get skipped).
    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(onComplete.mock.calls[0][0]).toMatchObject({
      lastAssistantContent: 'the final reply',
      operationId: OP,
      reason: 'done',
    });
    expect(onError).not.toHaveBeenCalled();

    expect(mockTopicSettleRunningOperation).toHaveBeenCalledWith(TOPIC, OP, expect.any(String));
  });

  it('cancelled terminal signal finalizes the run as interrupted', async () => {
    const { onComplete, onError } = registerHooks();

    await createCaller().notify({
      cancelled: true,
      content: '',
      done: true,
      operationId: OP,
      role: 'assistant',
      topicId: TOPIC,
    });

    expect(mockPublishAgentRuntimeEnd).toHaveBeenCalledWith(
      expect.objectContaining({
        finalState: { reason: 'interrupted' },
        operationId: OP,
        reason: 'interrupted',
      }),
    );
    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(onComplete.mock.calls[0][0]).toMatchObject({
      operationId: OP,
      reason: 'interrupted',
    });
    expect(onError).not.toHaveBeenCalled();
    expect(mockInstantiateVerifyPlan).not.toHaveBeenCalled();
    expect(mockTopicSettleRunningOperation).toHaveBeenCalledWith(TOPIC, OP, expect.any(String));
  });

  it('uses the marker snapshot read before terminal lifecycle completion', async () => {
    const completeOperationSpy = vi
      .spyOn(CompletionLifecycle.prototype, 'completeOperation')
      .mockResolvedValue(undefined);

    await createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC });

    await vi.waitFor(() => expect(completeOperationSpy).toHaveBeenCalledTimes(1));
    expect(completeOperationSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        orchestrationRole: undefined,
        serializedHooks: expect.arrayContaining([
          expect.objectContaining({ id: 'task-on-complete' }),
        ]),
      }),
      'done',
      expect.anything(),
    );
    // The lifecycle must not issue a second topic lookup for its hooks.
    expect(mockTopicFindById).toHaveBeenCalledTimes(1);
    completeOperationSpy.mockRestore();
  });

  it('leaves the marker intact so a failed terminal lifecycle can retry', async () => {
    const completeOperationSpy = vi
      .spyOn(CompletionLifecycle.prototype, 'completeOperation')
      .mockRejectedValueOnce(new Error('lifecycle failed'))
      .mockResolvedValue(undefined);

    await expect(
      createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC }),
    ).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });

    expect(mockPublishAgentRuntimeEnd).not.toHaveBeenCalled();
    expect(mockTopicSettleRunningOperation).not.toHaveBeenCalled();

    await expect(
      createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC }),
    ).resolves.toMatchObject({ messageId: FINAL_MSG_ID, topicId: TOPIC });

    expect(completeOperationSpy).toHaveBeenCalledTimes(2);
    expect(mockPublishAgentRuntimeEnd).toHaveBeenCalledTimes(1);
    expect(mockTopicSettleRunningOperation).toHaveBeenCalledWith(TOPIC, OP, expect.any(String));
    completeOperationSpy.mockRestore();
  });

  it('retries a failed stream publish without firing completion hooks again', async () => {
    const completeOperationSpy = vi
      .spyOn(CompletionLifecycle.prototype, 'completeOperation')
      .mockResolvedValue(undefined);
    mockTopicFindById
      .mockResolvedValueOnce({
        agentId: 'agent-1',
        metadata: { runningOperation: { operationId: OP, assistantMessageId: FINAL_MSG_ID } },
      })
      .mockResolvedValueOnce({ agentId: 'agent-1', metadata: { runningOperation: null } });
    mockTopicSettleRunningOperation.mockResolvedValueOnce({
      isRoot: true,
      status: 'settled',
      operation: { operationId: OP, assistantMessageId: FINAL_MSG_ID },
    });
    mockOpFindById.mockResolvedValue({
      completedAt: new Date(),
      parentOperationId: null,
      taskId: null,
    });
    mockPublishAgentRuntimeEnd
      .mockRejectedValueOnce(new Error('stream unavailable'))
      .mockResolvedValue(undefined);

    await expect(
      createCaller().notify({
        content: '',
        done: true,
        operationId: OP,
        role: 'assistant',
        topicId: TOPIC,
      }),
    ).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });

    await createCaller().notify({
      content: '',
      done: true,
      operationId: OP,
      role: 'assistant',
      topicId: TOPIC,
    });

    expect(completeOperationSpy).toHaveBeenCalledTimes(1);
    expect(mockPublishAgentRuntimeEnd).toHaveBeenCalledTimes(2);
    expect(mockTopicSettleRunningOperation).toHaveBeenCalledTimes(1);
    completeOperationSpy.mockRestore();
  });

  it('durably ensures the verify plan for a task-bound run before the gate', async () => {
    // The start-side plan instantiation (execAgent) is fire-and-forget on a
    // SEPARATE CompletionLifecycle instance, so the completion-side gate here
    // can't await it — a fast remote task could reach the gate before the plan
    // persists and silently skip verify. This path must re-run the idempotent
    // instantiation for a top-level task op so the gate has a plan to read.
    const { onComplete } = registerHooks();
    mockOpFindById.mockResolvedValue({ parentOperationId: null, taskId: 'task-9' });

    await createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC });

    await vi.waitFor(() => expect(mockInstantiateVerifyPlan).toHaveBeenCalledTimes(1));
    // Ensured with the run's own operationId + taskId (3rd arg is the params object).
    expect(mockInstantiateVerifyPlan.mock.calls[0][2]).toMatchObject({
      operationId: OP,
      taskId: 'task-9',
    });
    // Ordered before the gate: the ensure resolves before completeOperation fires
    // onComplete (→ runVerifyOnCompletion).
    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(mockInstantiateVerifyPlan.mock.invocationCallOrder[0]).toBeLessThan(
      onComplete.mock.invocationCallOrder[0],
    );
  });

  it('skips verify-plan instantiation for a repair / non-task run', async () => {
    registerHooks();
    // A repair op carries a parentOperationId — its plan comes from the repair
    // path, not the start-side instantiation.
    mockOpFindById.mockResolvedValue({ parentOperationId: 'parent-op', taskId: 'task-9' });

    await createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC });

    expect(mockTopicSettleRunningOperation).toHaveBeenCalledWith(TOPIC, OP, expect.any(String));
    expect(mockInstantiateVerifyPlan).not.toHaveBeenCalled();
  });

  it('error signal finalizes the run as failed and fires onError', async () => {
    const { onComplete, onError } = registerHooks();

    await createCaller().notify({
      content: '',
      error: { message: 'remote crashed', type: 'HeteroProcessError' },
      role: 'assistant',
      topicId: TOPIC,
    });

    expect(mockPublishAgentRuntimeEnd).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: OP, reason: 'error' }),
    );

    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0][0]).toMatchObject({
      errorMessage: 'remote crashed',
      errorType: 'HeteroProcessError',
      reason: 'error',
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('finalizes a child operation without clearing the supervisor marker', async () => {
    const childOperationId = 'op-child-1';
    const completeOperationSpy = vi
      .spyOn(CompletionLifecycle.prototype, 'completeOperation')
      .mockResolvedValue(undefined);
    mockTopicFindById.mockResolvedValue({
      agentId: 'agent-1',
      metadata: {
        runningOperation: {
          childOperations: [{ operationId: childOperationId, orchestrationRole: 'member' }],
          operationId: OP,
        },
      },
    });
    mockTopicSettleRunningOperation.mockResolvedValue({
      isRoot: false,
      status: 'settled',
      operation: { operationId: childOperationId, orchestrationRole: 'member' },
    });

    await createCaller().notify({
      content: '',
      done: true,
      operationId: childOperationId,
      role: 'assistant',
      topicId: TOPIC,
    });

    expect(mockPublishAgentRuntimeEnd).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: childOperationId, reason: 'success' }),
    );
    expect(mockTopicSettleRunningOperation).toHaveBeenCalledWith(
      TOPIC,
      childOperationId,
      expect.any(String),
    );
    expect(completeOperationSpy).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: childOperationId, orchestrationRole: 'member' }),
      'done',
      expect.anything(),
    );
    expect(mockTopicUpdateMetadata).not.toHaveBeenCalledWith(TOPIC, { runningOperation: null });
    completeOperationSpy.mockRestore();
  });

  it('accepts a legacy callback when there is one remote child', async () => {
    const childOperationId = 'op-child-legacy';
    const completeOperationSpy = vi
      .spyOn(CompletionLifecycle.prototype, 'completeOperation')
      .mockResolvedValue(undefined);
    mockTopicFindById.mockResolvedValue({
      agentId: 'agent-1',
      metadata: {
        runningOperation: {
          childOperations: [
            { operationId: childOperationId, heteroType: 'openclaw', orchestrationRole: 'member' },
          ],
          operationId: OP,
        },
      },
    });
    mockTopicSettleRunningOperation.mockResolvedValue({
      isRoot: false,
      status: 'settled',
      operation: { operationId: childOperationId, orchestrationRole: 'member' },
    });

    await createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC });

    expect(completeOperationSpy).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: childOperationId }),
      'done',
      expect.anything(),
    );
    expect(mockTopicSettleRunningOperation).toHaveBeenCalledWith(
      TOPIC,
      childOperationId,
      expect.any(String),
    );
    completeOperationSpy.mockRestore();
  });

  it('requires operationId when multiple remote children are active', async () => {
    mockTopicFindById.mockResolvedValue({
      agentId: 'agent-1',
      metadata: {
        runningOperation: {
          childOperations: [
            { operationId: 'op-child-1', heteroType: 'openclaw', orchestrationRole: 'member' },
            { operationId: 'op-child-2', heteroType: 'hermes', orchestrationRole: 'member' },
          ],
          operationId: OP,
        },
      },
    });

    await expect(
      createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(mockTopicSettleRunningOperation).not.toHaveBeenCalled();
  });

  it('ignores a repeated child terminal callback after its marker was removed', async () => {
    const childOperationId = 'op-child-1';
    const activeTopic = {
      agentId: 'agent-1',
      metadata: {
        runningOperation: {
          childOperations: [{ operationId: childOperationId, orchestrationRole: 'member' }],
          operationId: OP,
        },
      },
    };
    const completeOperationSpy = vi
      .spyOn(CompletionLifecycle.prototype, 'completeOperation')
      .mockResolvedValue(undefined);
    mockTopicFindById.mockResolvedValueOnce(activeTopic).mockResolvedValueOnce({
      ...activeTopic,
      metadata: {
        runningOperation: {
          childOperations: [],
          operationId: OP,
        },
      },
    });
    mockTopicSettleRunningOperation
      .mockResolvedValueOnce({
        isRoot: false,
        status: 'settled',
        operation: { operationId: childOperationId, orchestrationRole: 'member' },
      })
      .mockResolvedValueOnce({ status: 'missing' });

    await createCaller().notify({
      content: '',
      done: true,
      operationId: childOperationId,
      role: 'assistant',
      topicId: TOPIC,
    });
    await vi.waitFor(() => expect(completeOperationSpy).toHaveBeenCalledTimes(1));

    const duplicate = await createCaller().notify({
      content: '',
      done: true,
      operationId: childOperationId,
      role: 'assistant',
      topicId: TOPIC,
    });

    expect(duplicate).toEqual({ messageId: undefined, operationId: undefined, topicId: TOPIC });
    expect(completeOperationSpy).toHaveBeenCalledTimes(1);
    completeOperationSpy.mockRestore();
  });

  it('writes a child notification to its own placeholder message', async () => {
    const childOperationId = 'op-child-1';
    const childMessageId = 'msg-child';
    const supervisorMessageId = 'msg-supervisor';
    mockTopicFindById.mockResolvedValue({
      agentId: 'agent-1',
      metadata: {
        runningOperation: {
          assistantMessageId: supervisorMessageId,
          childOperations: [{ assistantMessageId: childMessageId, operationId: childOperationId }],
          operationId: OP,
        },
      },
    });
    mockMessageFindById.mockResolvedValue({ content: '', topicId: TOPIC });

    await createCaller().notify({
      content: 'child response',
      operationId: childOperationId,
      role: 'assistant',
      topicId: TOPIC,
    });

    expect(mockMessageUpdate).toHaveBeenCalledWith(childMessageId, { content: 'child response' });
    expect(mockMessageUpdate).not.toHaveBeenCalledWith(supervisorMessageId, expect.anything());
    expect(mockPublishStreamEvent).toHaveBeenCalledWith(
      childOperationId,
      expect.objectContaining({ type: 'notify_update' }),
    );
  });

  it('refreshes the run lease on a nonterminal remote progress callback', async () => {
    await createCaller().notify({
      content: 'progress',
      operationId: OP,
      role: 'assistant',
      topicId: TOPIC,
    });

    // The stale-operation sweep retires a stateless run whose lease went silent
    // for the hetero window; a remote provider never calls `heteroIngest`, so
    // this path is the only thing keeping an active remote run's lease fresh.
    expect(mockOpTouchRunning).toHaveBeenCalledWith(OP);
    expect(mockOpTouchRunning).toHaveBeenCalledTimes(1);
    expect(mockMessageUpdate).toHaveBeenCalledWith(FINAL_MSG_ID, { content: 'progress' });
  });

  it('does not touch the lease on a terminal signal', async () => {
    await createCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC });

    expect(mockOpTouchRunning).not.toHaveBeenCalled();
  });
});

describe('agentNotifyRouter.notify — an external agent run token', () => {
  // `oidcAuth` resolves an `agent:notify` operation token to this scope.
  const scopedCaller = () =>
    agentNotifyRouter.createCaller({
      heteroOperationScope: OP,
      serverDB: {},
      userId: 'user-1',
    } as any);

  beforeEach(() => {
    vi.clearAllMocks();
    mockTopicFindById.mockResolvedValue({
      agentId: 'agent-1',
      metadata: { runningOperation: { assistantMessageId: FINAL_MSG_ID, operationId: OP } },
    });
    mockOpFindById.mockResolvedValue({ agentId: 'agent-1', topicId: TOPIC });
    mockMessageFindById.mockResolvedValue({ content: '', topicId: TOPIC });
    mockMessageCreate.mockResolvedValue({ id: 'msg-new' });
  });

  it("posts the run's own reply, as its operation", async () => {
    await scopedCaller().notify({ content: 'hello', role: 'assistant', topicId: TOPIC });

    expect(mockOpFindById).toHaveBeenCalledWith(OP);
    expect(mockExecAgent).not.toHaveBeenCalled();
  });

  it("edits only its own run's reply, never someone else's message in the topic", async () => {
    mockOpFindById.mockResolvedValue({
      agentId: 'agent-1',
      createdAt: new Date('2026-12-03T10:00:00Z'),
      topicId: TOPIC,
    });

    // Its own placeholder.
    await scopedCaller().notify({
      content: 'v1',
      messageId: FINAL_MSG_ID,
      role: 'assistant',
      topicId: TOPIC,
    });
    // A reply its agent wrote during this run.
    mockMessageFindById.mockResolvedValueOnce({
      agentId: 'agent-1',
      createdAt: new Date('2026-12-03T10:01:00Z'),
      role: 'assistant',
      topicId: TOPIC,
    });
    await scopedCaller().notify({
      content: 'v2',
      messageId: 'msg-own',
      role: 'assistant',
      topicId: TOPIC,
    });
    expect(mockMessageUpdate).toHaveBeenCalledTimes(2);

    for (const message of [
      { agentId: null, createdAt: new Date('2026-12-03T10:02:00Z'), role: 'user' },
      { agentId: 'agent-2', createdAt: new Date('2026-12-03T10:02:00Z'), role: 'assistant' },
      { agentId: 'agent-1', createdAt: new Date('2026-12-03T09:00:00Z'), role: 'assistant' },
    ]) {
      mockMessageFindById.mockResolvedValueOnce({ ...message, topicId: TOPIC });
      await expect(
        scopedCaller().notify({
          content: 'overwrite',
          messageId: 'msg-other',
          role: 'assistant',
          topicId: TOPIC,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(mockMessageUpdate).toHaveBeenCalledTimes(2);
  });

  it('refuses a user turn or a continued turn', async () => {
    await expect(
      scopedCaller().notify({ content: 'go', role: 'user', topicId: TOPIC }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      scopedCaller().notify({ content: 'go', continue: true, role: 'assistant', topicId: TOPIC }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockExecAgent).not.toHaveBeenCalled();
  });

  it('refuses another operation, another topic, or another agent', async () => {
    await expect(
      scopedCaller().notify({
        content: 'x',
        operationId: 'op-other',
        role: 'assistant',
        topicId: TOPIC,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    mockOpFindById.mockResolvedValueOnce({ agentId: 'agent-1', topicId: 'topic-other' });
    await expect(
      scopedCaller().notify({ content: 'x', role: 'assistant', topicId: TOPIC }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      scopedCaller().notify({
        agentId: 'agent-2',
        content: 'x',
        role: 'assistant',
        topicId: TOPIC,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(mockMessageUpdate).not.toHaveBeenCalled();
  });

  describe('when the topic marker does not carry the run (hosted agent inbox)', () => {
    const openRun = {
      agentId: 'agent-1',
      completedAt: null,
      metadata: {
        externalInbox: {
          marker: { assistantMessageId: FINAL_MSG_ID, operationId: OP },
        },
      },
      topicId: TOPIC,
    };

    beforeEach(() => {
      mockOpFindById.mockResolvedValue(openRun);
      mockTopicSettleRunningOperation.mockResolvedValue({ status: 'stale' });
    });

    it.each([
      // A direct @mention has no server-side parent, so no marker is ever written.
      ['was never written', {}],
      // The user keeps chatting while the agent takes minutes to answer.
      ['was replaced by a later turn', { runningOperation: { operationId: 'op-later' } }],
    ])('posts the reply and ends the run when the marker %s', async (_case, metadata) => {
      mockTopicFindById.mockResolvedValue({ agentId: 'agent-1', metadata });

      const written = await scopedCaller().notify({
        content: 'late reply',
        role: 'assistant',
        topicId: TOPIC,
      });
      await scopedCaller().notify({ content: '', done: true, role: 'assistant', topicId: TOPIC });

      expect(written.messageId).toBe(FINAL_MSG_ID);
      expect(mockMessageUpdate).toHaveBeenCalledWith(FINAL_MSG_ID, { content: 'late reply' });
      expect(mockPublishAgentRuntimeEnd).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: OP, reason: 'success' }),
      );
    });

    it("does not let a recovered run overwrite a later turn's reply", async () => {
      mockOpFindById.mockResolvedValue({ ...openRun, createdAt: new Date('2026-12-03T10:00:00Z') });
      mockTopicFindById.mockResolvedValue({
        agentId: 'agent-1',
        metadata: { runningOperation: { operationId: 'op-later' } },
      });
      // Same agent, written after this run started: only the placeholder binding stops it.
      mockMessageFindById.mockResolvedValue({
        agentId: 'agent-1',
        createdAt: new Date('2026-12-03T10:05:00Z'),
        role: 'assistant',
        topicId: TOPIC,
      });

      await expect(
        scopedCaller().notify({
          content: 'overwrite',
          messageId: 'msg-later',
          role: 'assistant',
          topicId: TOPIC,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(mockMessageUpdate).not.toHaveBeenCalled();
    });

    it('ignores progress for a run that completed while the call was in flight', async () => {
      // First read authorizes the token; by the time of the fallback the final reply landed.
      mockOpFindById
        .mockResolvedValueOnce(openRun)
        .mockResolvedValue({ ...openRun, completedAt: new Date() });
      mockTopicFindById.mockResolvedValue({ agentId: 'agent-1', metadata: {} });

      const written = await scopedCaller().notify({
        content: 'delayed progress',
        role: 'assistant',
        topicId: TOPIC,
      });

      expect(written.messageId).toBeUndefined();
      expect(mockMessageUpdate).not.toHaveBeenCalled();
    });

    it('still ignores a reply for a run that already completed', async () => {
      mockOpFindById.mockResolvedValue({ ...openRun, completedAt: new Date() });
      mockTopicFindById.mockResolvedValue({ agentId: 'agent-1', metadata: {} });

      const written = await scopedCaller().notify({
        content: 'too late',
        role: 'assistant',
        topicId: TOPIC,
      });

      expect(written.messageId).toBeUndefined();
      expect(mockMessageUpdate).not.toHaveBeenCalled();
    });
  });
});
