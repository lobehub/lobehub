import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertCanUseAgentRunConversation: vi.fn(),
  assertCanUseOperationAgent: vi.fn(),
  assertOperationVisibleToCaller: vi.fn(),
  bridge: vi.fn(),
  execAgent: vi.fn(),
  findToolMessageIdByToolCallId: vi.fn(),
  heteroClear: vi.fn(),
  heteroList: vi.fn(),
  heteroRestore: vi.fn(),
  heteroTake: vi.fn(),
  interruptTask: vi.fn(),
  loadAgentState: vi.fn(),
  publishStreamEvent: vi.fn(),
  mergeMetadata: vi.fn(),
  recordCallerToolTimings: vi.fn(),
  queueFollowUp: vi.fn(),
  resumeParkedClientTools: vi.fn(),
  runContextGet: vi.fn(),
  runContextSet: vi.fn(),
  startComposerRun: vi.fn(),
  stopPendingApprovalBatch: vi.fn(),
}));

vi.mock('@/server/routers/lambda/_helpers/operationReadGuard', () => ({
  assertOperationVisibleToCaller: mocks.assertOperationVisibleToCaller,
}));
vi.mock('@/server/routers/lambda/_helpers/workspaceAgentGuard', () => ({
  assertCanUseWorkspaceAgent: vi.fn(),
}));
vi.mock('@/server/routers/lambda/aiAgent/guards', () => ({
  assertCanUseAgentRunConversation: mocks.assertCanUseAgentRunConversation,
  assertCanUseOperationAgent: mocks.assertCanUseOperationAgent,
}));
vi.mock('@/server/routers/lambda/aiAgent/exec', () => ({
  bridgeLegacyResumeToSourceIntervention: mocks.bridge,
}));
vi.mock('@/server/routers/lambda/aiAgent/intervention', () => ({
  stopPendingApprovalBatch: mocks.stopPendingApprovalBatch,
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    execAgent = mocks.execAgent;
    interruptTask = mocks.interruptTask;
  },
}));
vi.mock('@/server/services/aiAgent/composerRun', () => ({
  startComposerRun: mocks.startComposerRun,
}));
vi.mock('@/server/services/aiAgent/topicStartReservation', () => ({
  ForeignLiveRunError: class extends Error {},
  TopicStartReservationError: class extends Error {},
}));
vi.mock('@/server/services/aiAgent/steerQueue/followUps', () => ({
  listFollowUps: vi.fn(),
  queueFollowUp: mocks.queueFollowUp,
  withdrawFollowUp: vi.fn(),
}));
vi.mock('@/server/services/agentRuntime', () => ({ AgentRuntimeService: class {} }));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    agentRunContext: { get: mocks.runContextGet, set: mocks.runContextSet },
    heteroCallerTools: {
      clear: mocks.heteroClear,
      list: mocks.heteroList,
      restore: mocks.heteroRestore,
      take: mocks.heteroTake,
    },
  },
}));
vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createAgentStateManager: () => ({ loadAgentState: mocks.loadAgentState }),
  createStreamEventManager: () => ({
    getStreamHistory: async () => [],
    publishStreamEvent: mocks.publishStreamEvent,
  }),
}));
vi.mock('@/server/services/heterogeneousAgent/finalizeTrace', () => ({
  createHeteroTraceRecorder: () => ({ recordCallerToolTimings: mocks.recordCallerToolTimings }),
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    mergeMetadata = mocks.mergeMetadata;
  },
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: class {
    findToolMessageIdByToolCallId = mocks.findToolMessageIdByToolCallId;
  },
}));
vi.mock('./client-tool-resume.responses', () => ({
  ClientToolResumeError: class extends Error {
    constructor(
      message: string,
      readonly reason = 'mismatch',
    ) {
      super(message);
    }
  },
  resumeParkedClientTools: mocks.resumeParkedClientTools,
}));

const { RunRestService, toRunStatus } = await import('./run.service');
const { ClientToolResumeError } = await import('./client-tool-resume.responses');

const baseRow = {
  agentId: 'agt-1',
  chatGroupId: null,
  completedAt: null,
  completionReason: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  currency: 'USD',
  error: null,
  id: 'op-1',
  llmCalls: null,
  maxSteps: null,
  metadata: {},
  model: 'gpt-5',
  parentOperationId: null,
  provider: 'openai',
  startedAt: new Date('2026-01-01T00:00:01Z'),
  status: 'running',
  taskId: null,
  threadId: null,
  toolCalls: null,
  topicId: 'tpc-1',
  totalCost: null,
  totalInputTokens: null,
  totalOutputTokens: null,
  totalTokens: null,
  trigger: 'api',
  userId: 'user-1',
  workspaceId: null as string | null,
};

/** A drizzle stand-in: every select chain resolves to `rows`. */
const fakeDb = (rows: unknown[]) => {
  const chain: any = {
    from: () => chain,
    limit: async () => rows,
    orderBy: () => chain,
    where: () => chain,
  };
  return { select: () => chain } as any;
};

const approvalState = {
  pendingApprovalBatch: { id: 'batch-1' },
  pendingToolMessageIds: { 'call-1': 'tmsg-1' },
  pendingToolsCalling: [
    {
      apiName: 'runCommand',
      arguments: '{"cmd":"ls"}',
      id: 'call-1',
      identifier: 'lobe-local-system',
    },
  ],
  status: 'waiting_for_human',
  usage: {
    llm: { apiCalls: 1, tokens: { input: 10, output: 5, total: 15 } },
    tools: { totalCalls: 0 },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertOperationVisibleToCaller.mockResolvedValue(undefined);
  mocks.loadAgentState.mockResolvedValue(null);
  mocks.runContextGet.mockResolvedValue(undefined);
  mocks.runContextSet.mockResolvedValue(true);
  mocks.heteroList.mockResolvedValue([]);
  mocks.heteroTake.mockImplementation(async (_id: string, ids: string[]) => ids);
});

const canvasContext = {
  content: [{ tag: 'boards', value: [{ id: 'b1' }] }],
  name: 'canvas_snapshot',
};
const canvasFragment = {
  content: {
    sections: [{ format: 'json', tag: 'boards', value: [{ id: 'b1' }] }],
    type: 'sections',
  },
  placement: 'virtual_tail',
  presentation: 'tool_result',
  wrapper: { tag: 'canvas_snapshot' },
};

describe('RunRestService.requireRun workspace isolation', () => {
  it('checks the caller and source on each live batch without fetching a full run', async () => {
    const db = fakeDb([baseRow]);
    const select = vi.spyOn(db, 'select');
    const service = new RunRestService(db, 'user-2', 'ws-1');
    await service.assertRunVisible('op-1');
    expect(mocks.assertOperationVisibleToCaller).toHaveBeenCalledWith({
      db,
      userId: 'user-2',
      workspaceId: 'ws-1',
      operationId: 'op-1',
    });
    expect(select).not.toHaveBeenCalled();
    const refusal = new Error('retired');
    mocks.assertOperationVisibleToCaller.mockRejectedValueOnce(refusal);
    await expect(service.assertRunVisible('op-1')).rejects.toBe(refusal);
  });

  it('returns a personal run in personal scope', async () => {
    const service = new RunRestService(fakeDb([baseRow]), 'user-1');
    await expect(service.requireRun('op-1')).resolves.toMatchObject({ id: 'op-1' });
  });

  it('hides a workspace run from the personal scope, even for its owner', async () => {
    const service = new RunRestService(fakeDb([{ ...baseRow, workspaceId: 'ws-1' }]), 'user-1');
    await expect(service.requireRun('op-1')).rejects.toMatchObject({ name: 'NotFoundError' });
  });

  it('hides a run of another workspace', async () => {
    const service = new RunRestService(
      fakeDb([{ ...baseRow, workspaceId: 'ws-1' }]),
      'user-1',
      'ws-2',
    );
    await expect(service.requireRun('op-1')).rejects.toMatchObject({ name: 'NotFoundError' });
  });

  it("propagates the visibility guard's refusal for someone else's run", async () => {
    const refusal = Object.assign(new Error('Operation not found'), { name: 'TRPCError' });
    mocks.assertOperationVisibleToCaller.mockRejectedValue(refusal);
    const service = new RunRestService(fakeDb([baseRow]), 'user-2');
    await expect(service.requireRun('op-1')).rejects.toBe(refusal);
  });
});

describe('toRunStatus', () => {
  it.each([
    ['idle', null, 'queued'],
    ['running', null, 'running'],
    ['running', { status: 'waiting_for_human' }, 'waiting_for_human'],
    [
      'running',
      { pendingToolsCalling: [{ identifier: 'lobe-client-fn' }], status: 'waiting_for_async_tool' },
      'waiting_for_tool_results',
    ],
    [
      'running',
      { pendingToolsCalling: [{ identifier: 'lobe-sub-agent' }], status: 'waiting_for_async_tool' },
      'waiting_for_async_tool',
    ],
    ['waiting_for_client', null, 'running'],
    ['done', { status: 'running' }, 'completed'],
    ['error', null, 'failed'],
    ['interrupted', null, 'cancelled'],
    ['abandoned', null, 'abandoned'],
  ] as const)('row %s + state %j → %s', (row, state, expected) => {
    expect(toRunStatus(row, state as any)).toBe(expected);
  });

  it('reports a started run whose state is still idle as running', () => {
    expect(toRunStatus('running', { status: 'idle' } as any, true)).toBe('running');
    expect(toRunStatus('running', { status: 'idle' } as any, false)).toBe('queued');
  });
});

describe('RunRestService.getRun', () => {
  const journal = (types: string[]) => ({
    getStreamHistory: vi.fn(async () => types.map((type) => ({ type }) as any)),
  });

  it('reports running while the first step streams, before the idle state is saved again', async () => {
    mocks.loadAgentState.mockResolvedValue({ status: 'idle' });
    const service = new RunRestService(fakeDb([baseRow]), 'user-1', undefined, {
      journal: journal(['stream_chunk']),
    });

    await expect(service.getRun('op-1')).resolves.toMatchObject({ status: 'running' });
  });

  it('reports queued until a step starts', async () => {
    mocks.loadAgentState.mockResolvedValue({ status: 'idle' });
    const service = new RunRestService(fakeDb([baseRow]), 'user-1', undefined, {
      journal: journal(['agent_runtime_init']),
    });

    await expect(service.getRun('op-1')).resolves.toMatchObject({ status: 'queued' });
  });

  it('reports an idle reservation as queued without reading the journal', async () => {
    mocks.loadAgentState.mockResolvedValue(null);
    const events = journal(['stream_chunk']);
    const service = new RunRestService(
      fakeDb([{ ...baseRow, status: 'idle' }]),
      'user-1',
      undefined,
      {
        journal: events,
      },
    );

    await expect(service.getRun('op-1')).resolves.toMatchObject({ status: 'queued' });
    expect(events.getStreamHistory).not.toHaveBeenCalled();
  });

  it('reports a parked run with its pending interventions and live usage', async () => {
    mocks.loadAgentState.mockResolvedValue(approvalState);
    const service = new RunRestService(fakeDb([baseRow]), 'user-1');

    const run = await service.getRun('op-1');

    expect(run).toMatchObject({
      id: 'op-1',
      pendingInterventionCount: 1,
      result: null,
      status: 'waiting_for_human',
      stepCount: 1,
      usage: { inputTokens: 10, llmCalls: 1, outputTokens: 5, toolCalls: 0, totalTokens: 15 },
    });
  });
});

describe('RunRestService.resolveIntervention', () => {
  const service = () => new RunRestService(fakeDb([baseRow]), 'user-1');

  beforeEach(() => {
    mocks.loadAgentState.mockResolvedValue(approvalState);
    mocks.bridge.mockResolvedValue(undefined);
    mocks.startComposerRun.mockResolvedValue({ operationId: 'op-2' });
  });

  it('resumes an approval as the app does and links the continuation', async () => {
    const result = await service().resolveIntervention('op-1', 'call-1', { action: 'approve' });

    expect(result).toEqual({ continuedByRunId: 'op-2', interventionId: 'call-1' });
    expect(mocks.startComposerRun).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        appContext: { groupId: undefined, threadId: undefined, topicId: 'tpc-1' },
        parentMessageId: 'tmsg-1',
        prompt: '',
        resumeApproval: { decision: 'approved', parentMessageId: 'tmsg-1', toolCallId: 'call-1' },
      }),
    );
    expect(mocks.mergeMetadata).toHaveBeenCalledWith('op-1', { continuedByRunId: 'op-2' });
    expect(mocks.runContextSet).not.toHaveBeenCalled();
  });

  it("starts the continuation with the parked run's latest context", async () => {
    mocks.loadAgentState.mockResolvedValue({ ...approvalState, additionalContexts: [] });
    mocks.runContextGet.mockResolvedValue([canvasFragment]);
    await service().resolveIntervention('op-1', 'call-1', { action: 'approve' });
    expect(mocks.startComposerRun.mock.calls[0][1].additionalContexts).toEqual([canvasFragment]);
    // Pinned under the parked run for a durable continuation, before it exists.
    expect(mocks.runContextSet).toHaveBeenCalledWith('op-1', [canvasFragment]);
    expect(mocks.runContextSet.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.bridge.mock.invocationCallOrder[0],
    );
  });

  it('inherits the context a run started with when it was never replaced', async () => {
    mocks.loadAgentState.mockResolvedValue({
      ...approvalState,
      additionalContexts: [canvasFragment],
    });
    await service().resolveIntervention('op-1', 'call-1', { action: 'approve' });
    expect(mocks.startComposerRun.mock.calls[0][1].additionalContexts).toEqual([canvasFragment]);
  });

  it('maps a reject that continues to rejected_continue with its reason', async () => {
    await service().resolveIntervention('op-1', 'call-1', {
      action: 'reject',
      continue: true,
      reason: 'not now',
    });
    expect(mocks.startComposerRun.mock.calls[0][1].resumeApproval).toEqual({
      decision: 'rejected_continue',
      parentMessageId: 'tmsg-1',
      rejectionReason: 'not now',
      toolCallId: 'call-1',
    });
  });

  it('uses the durable intervention row when the deployment has one', async () => {
    mocks.bridge.mockResolvedValue({ operationId: 'op-3' });
    const result = await service().resolveIntervention('op-1', 'call-1', { action: 'approve' });
    expect(result.continuedByRunId).toBe('op-3');
    expect(mocks.startComposerRun).not.toHaveBeenCalled();
  });

  it('refuses an answer to an approval', async () => {
    await expect(
      service().resolveIntervention('op-1', 'call-1', { action: 'answer', content: 'yes' }),
    ).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('answers a question with the tool result', async () => {
    mocks.loadAgentState.mockResolvedValue({
      ...approvalState,
      pendingToolsCalling: [
        {
          apiName: 'askUserQuestion',
          arguments: '{}',
          id: 'call-1',
          identifier: 'lobe-user-interaction',
        },
      ],
    });
    await service().resolveIntervention('op-1', 'call-1', {
      action: 'answer',
      answers: { q1: 'Tokyo' },
      content: 'Tokyo',
    });
    expect(mocks.startComposerRun.mock.calls[0][1].resumeToolResult).toEqual({
      content: 'Tokyo',
      outcome: 'submitted',
      parentMessageId: 'tmsg-1',
      pluginState: { askUserAnswers: { q1: 'Tokyo' } },
      toolCallId: 'call-1',
    });
  });

  it('answers 404 for an intervention the run does not wait on', async () => {
    await expect(
      service().resolveIntervention('op-1', 'call-x', { action: 'approve' }),
    ).rejects.toMatchObject({ name: 'NotFoundError' });
  });
});

describe('RunRestService.cancelRun', () => {
  it('settles a run parked on approvals instead of flagging an interrupt', async () => {
    mocks.loadAgentState.mockResolvedValue(approvalState);
    const result = await new RunRestService(fakeDb([baseRow]), 'user-1').cancelRun('op-1');

    expect(result).toEqual({ cancelled: true, id: 'op-1', status: 'cancelled' });
    expect(mocks.stopPendingApprovalBatch).toHaveBeenCalledWith(expect.anything(), {
      batchId: 'batch-1',
      operationId: 'op-1',
      toolMessageIds: ['tmsg-1'],
      topicId: 'tpc-1',
    });
    expect(mocks.interruptTask).not.toHaveBeenCalled();
  });

  it('interrupts a running run', async () => {
    mocks.interruptTask.mockResolvedValue({ success: true });
    await new RunRestService(fakeDb([baseRow]), 'user-1').cancelRun('op-1');
    expect(mocks.interruptTask).toHaveBeenCalledWith({ operationId: 'op-1', topicId: 'tpc-1' });
  });

  it('leaves a finished run alone', async () => {
    const result = await new RunRestService(
      fakeDb([{ ...baseRow, status: 'done' }]),
      'user-1',
    ).cancelRun('op-1');
    expect(result).toEqual({ cancelled: false, id: 'op-1', status: 'completed' });
    expect(mocks.interruptTask).not.toHaveBeenCalled();
  });
});

describe('RunRestService.submitToolResults', () => {
  const body = { results: [{ callId: 'call-1', output: '42' }] };

  it.each([
    ['already_submitted', 'ConflictError'],
    ['mismatch', 'ValidationError'],
  ] as const)('answers a %s resume error as %s, not a 500', async (reason, name) => {
    mocks.resumeParkedClientTools.mockRejectedValue(new ClientToolResumeError('nope', reason));
    await expect(
      new RunRestService(fakeDb([baseRow]), 'user-1').submitToolResults('op-1', body),
    ).rejects.toMatchObject({ name });
  });

  it('resumes only this run, in the background', async () => {
    mocks.resumeParkedClientTools.mockResolvedValue({ callIds: ['call-1'], operationId: 'op-1' });
    const result = await new RunRestService(fakeDb([baseRow]), 'user-1').submitToolResults(
      'op-1',
      body,
    );
    expect(result).toEqual({ callIds: ['call-1'], id: 'op-1', state: 'resumed' });
    expect(mocks.resumeParkedClientTools).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-1', resumeInBackground: true, topicId: 'tpc-1' }),
    );
    expect(mocks.runContextSet).not.toHaveBeenCalled();
  });

  it('stores the contexts only inside the accepted resume', async () => {
    mocks.resumeParkedClientTools.mockImplementation(async ({ beforeResume }) => {
      await beforeResume();
      return { callIds: ['call-1'], operationId: 'op-1' };
    });
    await new RunRestService(fakeDb([baseRow]), 'user-1').submitToolResults('op-1', {
      ...body,
      contexts: [canvasContext],
    });
    expect(mocks.runContextSet).toHaveBeenCalledWith('op-1', [canvasFragment]);
  });

  it('leaves the context alone when the results are rejected', async () => {
    mocks.resumeParkedClientTools.mockRejectedValue(
      new ClientToolResumeError('late', 'already_submitted'),
    );
    await expect(
      new RunRestService(fakeDb([baseRow]), 'user-1').submitToolResults('op-1', {
        ...body,
        contexts: [canvasContext],
      }),
    ).rejects.toMatchObject({ name: 'ConflictError' });
    expect(mocks.runContextSet).not.toHaveBeenCalled();
  });

  it('fails the resume when the contexts cannot be stored', async () => {
    mocks.runContextSet.mockResolvedValue(false);
    mocks.resumeParkedClientTools.mockImplementation(async ({ beforeResume }) => {
      await beforeResume();
      return { callIds: ['call-1'], operationId: 'op-1' };
    });
    await expect(
      new RunRestService(fakeDb([baseRow]), 'user-1').submitToolResults('op-1', {
        ...body,
        contexts: [canvasContext],
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });
});

describe('RunRestService.replaceContext', () => {
  it('stores the replacement for the run’s next model call', async () => {
    const result = await new RunRestService(fakeDb([baseRow]), 'user-1').replaceContext('op-1', {
      contexts: [canvasContext, { content: 'Be brief.', name: 'style', placement: 'prefix' }],
    });
    expect(result).toEqual({ id: 'op-1', state: 'next_call' });
    expect(mocks.runContextSet).toHaveBeenCalledWith('op-1', [
      canvasFragment,
      {
        content: { text: 'Be brief.', type: 'text' },
        placement: 'stable_prefix',
        wrapper: { tag: 'style' },
      },
    ]);
  });

  it('answers 409 for a finished run', async () => {
    await expect(
      new RunRestService(fakeDb([{ ...baseRow, status: 'done' }]), 'user-1').replaceContext(
        'op-1',
        { contexts: [] },
      ),
    ).rejects.toMatchObject({ name: 'ConflictError' });
    expect(mocks.runContextSet).not.toHaveBeenCalled();
  });

  it('answers 503 when the replacement cannot be stored', async () => {
    mocks.runContextSet.mockResolvedValue(false);
    await expect(
      new RunRestService(fakeDb([baseRow]), 'user-1').replaceContext('op-1', {
        contexts: [canvasContext],
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', name: 'TRPCError' });
  });
});

describe('RunRestService.queueMessage', () => {
  it('queues only behind this run', async () => {
    mocks.queueFollowUp.mockResolvedValue({ id: 'm1', length: 1, queued: true, state: 'queued' });
    await new RunRestService(fakeDb([baseRow]), 'user-1').queueMessage('op-1', { content: 'more' });
    expect(mocks.queueFollowUp).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        behindOperationId: 'op-1',
        scope: { threadId: null, topicId: 'tpc-1', userId: 'user-1' },
      }),
    );
  });

  it('answers 409 when the run is no longer the one taking messages', async () => {
    mocks.queueFollowUp.mockResolvedValue({ queued: false, reason: 'idle' });
    await expect(
      new RunRestService(fakeDb([baseRow]), 'user-1').queueMessage('op-1', { content: 'more' }),
    ).rejects.toMatchObject({ name: 'ConflictError' });
  });
});

describe('RunRestService.createRun', () => {
  it('starts the run under the API key that asked for it', async () => {
    mocks.execAgent.mockResolvedValue({ operationId: 'op-9', success: true, topicId: 'tpc-9' });
    const service = new RunRestService(fakeDb([]), 'user-1', undefined, { apiKeyId: 'key_1' });
    vi.spyOn(service as any, 'resolveOperationPermission').mockResolvedValue({ isPermitted: true });

    await service.createRun({ agentId: 'agt-1', input: 'hi' } as any);

    expect(mocks.execAgent).toHaveBeenCalledWith(expect.objectContaining({ apiKeyId: 'key_1' }));
  });

  it('starts the run under the OAuth client whose token asked for it', async () => {
    mocks.execAgent.mockResolvedValue({ operationId: 'op-9', success: true, topicId: 'tpc-9' });
    const service = new RunRestService(fakeDb([]), 'user-1', undefined, {
      oauthClientId: 'lca_cli',
    });
    vi.spyOn(service as any, 'resolveOperationPermission').mockResolvedValue({ isPermitted: true });

    await service.createRun({ agentId: 'agt-1', input: 'hi' } as any);

    expect(mocks.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({ oauthClientId: 'lca_cli' }),
    );
  });

  it("keeps the caller's metadata on the run it started", async () => {
    mocks.execAgent.mockResolvedValue({ operationId: 'op-9', success: true, topicId: 'tpc-9' });
    const service = new RunRestService(fakeDb([]), 'user-1');
    vi.spyOn(service as any, 'resolveOperationPermission').mockResolvedValue({ isPermitted: true });

    await service.createRun({
      agentId: 'agt-1',
      input: 'hi',
      metadata: { 'acme.sessionId': 's-1', 'part': 3 },
    } as any);

    expect(mocks.mergeMetadata).toHaveBeenCalledWith('op-9', {
      client: { 'acme.sessionId': 's-1', 'part': 3 },
    });
  });

  it('answers with the started run even when its metadata cannot be written', async () => {
    mocks.execAgent.mockResolvedValue({ operationId: 'op-9', success: true, topicId: 'tpc-9' });
    mocks.mergeMetadata.mockRejectedValueOnce(new Error('connection reset'));
    const service = new RunRestService(fakeDb([]), 'user-1');
    vi.spyOn(service as any, 'resolveOperationPermission').mockResolvedValue({ isPermitted: true });

    const run = await service.createRun({
      agentId: 'agt-1',
      input: 'hi',
      metadata: { 'acme.sessionId': 's-1' },
    } as any);

    expect(run).toMatchObject({ id: 'op-9' });
  });

  it('writes no metadata for a run started without any', async () => {
    mocks.execAgent.mockResolvedValue({ operationId: 'op-9', success: true, topicId: 'tpc-9' });
    const service = new RunRestService(fakeDb([]), 'user-1');
    vi.spyOn(service as any, 'resolveOperationPermission').mockResolvedValue({ isPermitted: true });

    await service.createRun({ agentId: 'agt-1', input: 'hi' } as any);

    expect(mocks.mergeMetadata).not.toHaveBeenCalled();
  });
});

describe('RunRestService with caller tools on an external agent runtime', () => {
  const heteroRow = { ...baseRow, metadata: { heteroCallerTools: true }, provider: 'claude-code' };
  const pendingCall = {
    arguments: '{"op":"extrude"}',
    createdAt: 1,
    id: 'call-1',
    name: 'cad_step',
  };

  it('reports the calls the agent waits on', async () => {
    mocks.heteroList.mockResolvedValue([pendingCall]);
    const run = await new RunRestService(fakeDb([heteroRow]), 'user-1').getRun('op-1');
    expect(run).toMatchObject({
      pendingToolCalls: [{ arguments: '{"op":"extrude"}', id: 'call-1', name: 'cad_step' }],
      status: 'waiting_for_tool_results',
    });
  });

  it('reports a run with nothing pending as running', async () => {
    const run = await new RunRestService(fakeDb([heteroRow]), 'user-1').getRun('op-1');
    expect(run).toMatchObject({ pendingToolCalls: [], status: 'running' });
  });

  it('hands each accepted result to the agent through the run stream', async () => {
    mocks.heteroList.mockResolvedValue([pendingCall, { ...pendingCall, id: 'call-2' }]);
    const result = await new RunRestService(fakeDb([heteroRow]), 'user-1').submitToolResults(
      'op-1',
      { results: [{ callId: 'call-1', output: 'extruded' }] },
    );

    expect(result).toEqual({ callIds: ['call-1'], id: 'op-1', state: 'resumed' });
    expect(mocks.heteroTake).toHaveBeenCalledWith('op-1', ['call-1']);
    expect(mocks.publishStreamEvent).toHaveBeenCalledWith('op-1', {
      data: { output: 'extruded', toolCallId: 'call-1' },
      stepIndex: 0,
      type: 'caller_tool_response',
    });
    expect(mocks.resumeParkedClientTools).not.toHaveBeenCalled();
  });

  it("records the caller's timings and the submit time of each result for the run's trace", async () => {
    mocks.heteroList.mockResolvedValue([pendingCall, { ...pendingCall, id: 'call-2' }]);
    const timings = {
      clientReceivedAt: '2026-12-17T00:00:02.000Z',
      computeFinishedAt: '2026-12-17T00:00:17.000Z',
      computeStartedAt: '2026-12-17T00:00:03.000Z',
    };

    await new RunRestService(fakeDb([heteroRow]), 'user-1').submitToolResults('op-1', {
      results: [
        { callId: 'call-1', output: 'extruded', timings },
        { callId: 'call-2', output: 'drilled' },
      ],
    });

    expect(mocks.publishStreamEvent).toHaveBeenCalledWith('op-1', {
      data: { output: 'extruded', toolCallId: 'call-1' },
      stepIndex: 0,
      type: 'caller_tool_response',
    });
    expect(mocks.recordCallerToolTimings).toHaveBeenCalledWith('op-1', [
      { callId: 'call-1', ...timings, submittedAt: expect.any(String) },
      { callId: 'call-2', submittedAt: expect.any(String) },
    ]);
  });

  it('drops timings outside the run lifetime instead of refusing the results', async () => {
    mocks.heteroList.mockResolvedValue([pendingCall]);
    const recent = new Date(Date.now() - 60_000).toISOString();

    const result = await new RunRestService(
      fakeDb([{ ...heteroRow, createdAt: new Date(Date.now() - 3_600_000), startedAt: null }]),
      'user-1',
    ).submitToolResults('op-1', {
      results: [
        {
          callId: 'call-1',
          output: 'extruded',
          timings: {
            clientReceivedAt: '2001-01-01T00:00:00.000Z',
            computeFinishedAt: '2999-01-01T00:00:00.000Z',
            computeStartedAt: recent,
          },
        },
      ],
    });

    expect(result).toMatchObject({ state: 'resumed' });
    expect(mocks.recordCallerToolTimings).toHaveBeenCalledWith('op-1', [
      { callId: 'call-1', computeStartedAt: recent, submittedAt: expect.any(String) },
    ]);
  });

  it('accepts the results when their timings cannot be recorded', async () => {
    mocks.heteroList.mockResolvedValue([pendingCall]);
    mocks.recordCallerToolTimings.mockRejectedValueOnce(new Error('store down'));

    const result = await new RunRestService(fakeDb([heteroRow]), 'user-1').submitToolResults(
      'op-1',
      { results: [{ callId: 'call-1', output: 'extruded' }] },
    );

    expect(result).toMatchObject({ state: 'resumed' });
  });

  it('puts back the calls whose results did not reach the agent, so they can be sent again', async () => {
    const secondCall = { ...pendingCall, id: 'call-2' };
    mocks.heteroList.mockResolvedValue([pendingCall, secondCall]);
    mocks.heteroTake.mockResolvedValue(['call-1', 'call-2']);
    mocks.heteroRestore.mockResolvedValue(undefined);
    mocks.publishStreamEvent
      .mockResolvedValueOnce('1-0')
      .mockRejectedValueOnce(new Error('XADD failed'));

    await expect(
      new RunRestService(fakeDb([heteroRow]), 'user-1').submitToolResults('op-1', {
        results: [
          { callId: 'call-1', output: 'a' },
          { callId: 'call-2', output: 'b' },
        ],
      }),
    ).rejects.toThrow('XADD failed');
    expect(mocks.heteroRestore).toHaveBeenCalledWith('op-1', [secondCall]);
  });

  it('keeps the timings of results delivered before a later one failed', async () => {
    const secondCall = { ...pendingCall, id: 'call-2' };
    mocks.heteroList.mockResolvedValue([pendingCall, secondCall]);
    mocks.heteroTake.mockResolvedValue(['call-1', 'call-2']);
    mocks.heteroRestore.mockResolvedValue(undefined);
    mocks.recordCallerToolTimings.mockRejectedValueOnce(new Error('store down'));
    mocks.publishStreamEvent
      .mockResolvedValueOnce('1-0')
      .mockRejectedValueOnce(new Error('XADD failed'));
    const timings = { computeStartedAt: new Date(Date.now() - 1000).toISOString() };

    await expect(
      new RunRestService(
        fakeDb([{ ...heteroRow, createdAt: new Date(Date.now() - 60_000), startedAt: null }]),
        'user-1',
      ).submitToolResults('op-1', {
        results: [
          { callId: 'call-1', output: 'a', timings },
          { callId: 'call-2', output: 'b', timings },
        ],
      }),
    ).rejects.toThrow('XADD failed');
    expect(mocks.recordCallerToolTimings).toHaveBeenCalledWith('op-1', [
      { callId: 'call-1', ...timings, submittedAt: expect.any(String) },
    ]);
  });

  it('refuses two results for the same call', async () => {
    mocks.heteroList.mockResolvedValue([pendingCall]);
    await expect(
      new RunRestService(fakeDb([heteroRow]), 'user-1').submitToolResults('op-1', {
        results: [
          { callId: 'call-1', output: 'a' },
          { callId: 'call-1', output: 'b' },
        ],
      }),
    ).rejects.toMatchObject({ name: 'ValidationError' });
    expect(mocks.publishStreamEvent).not.toHaveBeenCalled();
  });

  it('refuses results for calls the agent is not waiting on', async () => {
    mocks.heteroList.mockResolvedValue([pendingCall]);
    await expect(
      new RunRestService(fakeDb([heteroRow]), 'user-1').submitToolResults('op-1', {
        results: [{ callId: 'call-x', output: 'x' }],
      }),
    ).rejects.toMatchObject({ name: 'ValidationError' });
    expect(mocks.publishStreamEvent).not.toHaveBeenCalled();
  });

  it('answers a second delivery of the same results as a conflict', async () => {
    mocks.heteroList.mockResolvedValue([pendingCall]);
    mocks.heteroTake.mockResolvedValue([]);
    await expect(
      new RunRestService(fakeDb([heteroRow]), 'user-1').submitToolResults('op-1', {
        results: [{ callId: 'call-1', output: 'x' }],
      }),
    ).rejects.toMatchObject({ name: 'ConflictError' });
    expect(mocks.publishStreamEvent).not.toHaveBeenCalled();
  });

  it('cannot replace the contexts of a live external run', async () => {
    mocks.heteroList.mockResolvedValue([pendingCall]);
    await expect(
      new RunRestService(fakeDb([heteroRow]), 'user-1').submitToolResults('op-1', {
        contexts: [canvasContext],
        results: [{ callId: 'call-1', output: 'x' }],
      } as any),
    ).rejects.toMatchObject({ name: 'ConflictError' });
    await expect(
      new RunRestService(fakeDb([heteroRow]), 'user-1').replaceContext('op-1', {
        contexts: [canvasContext],
      } as any),
    ).rejects.toMatchObject({ name: 'ConflictError' });
    expect(mocks.runContextSet).not.toHaveBeenCalled();
  });

  it('drops the pending calls when the run is cancelled', async () => {
    mocks.interruptTask.mockResolvedValue({ success: true });
    await new RunRestService(fakeDb([heteroRow]), 'user-1').cancelRun('op-1');
    expect(mocks.interruptTask).toHaveBeenCalled();
    expect(mocks.heteroClear).toHaveBeenCalledWith('op-1');
  });

  it('passes the built-in tool switch to the run', async () => {
    mocks.execAgent.mockResolvedValue({ operationId: 'op-9', success: true, topicId: 'tpc-9' });
    const service = new RunRestService(fakeDb([]), 'user-1');
    vi.spyOn(service as any, 'resolveOperationPermission').mockResolvedValue({ isPermitted: true });

    await service.createRun({ agentId: 'agt-1', builtinTools: 'none', input: 'hi' } as any);

    expect(mocks.execAgent).toHaveBeenCalledWith(expect.objectContaining({ builtinTools: 'none' }));
  });
});
