import type * as ModelBankModule from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deployGo } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { AiAgentService } from '../index';
import { ForeignLiveRunError } from '../topicStartReservation';

const {
  mockCreateOperation,
  mockFindOperationById,
  mockFindTopicById,
  mockIsOperationInterrupted,
  mockMergeMetadata,
  mockGetLatestNonToolMessageId,
  mockGetLatestSpineMessageId,
  mockMessageCreate,
  mockMessageQuery,
  mockReleaseReservation,
  mockTryReserve,
} = vi.hoisted(() => ({
  mockCreateOperation: vi.fn(),
  mockFindOperationById: vi.fn(),
  mockFindTopicById: vi.fn(),
  mockIsOperationInterrupted: vi.fn(),
  mockMergeMetadata: vi.fn(),
  mockGetLatestNonToolMessageId: vi.fn(),
  mockGetLatestSpineMessageId: vi.fn(),
  mockMessageCreate: vi.fn(),
  mockMessageQuery: vi.fn(),
  mockReleaseReservation: vi.fn(),
  mockTryReserve: vi.fn(),
}));

vi.mock('@/libs/trusted-client', () => ({
  generateTrustedClientToken: vi.fn().mockReturnValue(undefined),
  getTrustedClientTokenForSession: vi.fn().mockResolvedValue(undefined),
  isTrustedClientEnabled: vi.fn().mockReturnValue(false),
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return {
      create: mockMessageCreate,
      getLatestNonToolMessageId: mockGetLatestNonToolMessageId,
      getLatestSpineMessageId: mockGetLatestSpineMessageId,
      query: mockMessageQuery,
      update: vi.fn().mockResolvedValue({}),
    };
  }),
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: vi.fn().mockResolvedValue({
        chatConfig: {},
        files: [],
        id: 'agent-1',
        knowledgeBases: [],
        model: 'gpt-4',
        plugins: [],
        provider: 'openai',
        systemRole: 'You are a helpful assistant',
      }),
      queryAgents: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: vi.fn().mockResolvedValue({
        chatConfig: {},
        files: [],
        id: 'agent-1',
        knowledgeBases: [],
        model: 'gpt-4',
        plugins: [],
        provider: 'openai',
        systemRole: 'You are a helpful assistant',
      }),
    };
  }),
}));

vi.mock('@/database/models/plugin', () => ({
  PluginModel: vi.fn().mockImplementation(function () {
    return {
      query: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return {
      resolveConversationMode: vi.fn(async (_topicId: string, fallback: string) => fallback),
      create: vi.fn().mockResolvedValue({ id: 'topic-1' }),
      findById: mockFindTopicById,
      releaseTaskCallbackReservation: mockReleaseReservation,
      tryReserveTaskCallback: mockTryReserve,
      updateMetadata: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return { findById: mockFindOperationById, mergeMetadata: mockMergeMetadata };
  }),
}));

vi.mock('@/database/models/thread', () => ({
  ThreadModel: vi.fn().mockImplementation(function () {
    return {
      create: vi.fn(),
      findById: vi.fn(),
      update: vi.fn(),
    };
  }),
}));

vi.mock('@/database/models/chatGroup', () => ({
  ChatGroupModel: vi.fn().mockImplementation(function () {
    return {
      findById: vi.fn().mockResolvedValue(undefined),
      getGroupAgentsWithMeta: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {
      createOperation: mockCreateOperation,
      isOperationInterrupted: mockIsOperationInterrupted,
    };
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn().mockImplementation(function () {
    return {
      getLobehubSkillManifests: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/composio', () => ({
  ComposioService: vi.fn().mockImplementation(function () {
    return {
      getComposioManifests: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      uploadFromUrl: vi.fn(),
    };
  }),
}));

vi.mock('@/server/modules/Mecha', () => ({
  createServerAgentToolsEngine: vi.fn().mockReturnValue({
    generateToolsDetailed: vi.fn().mockReturnValue({ enabledToolIds: [], tools: [] }),
    getEnabledPluginManifests: vi.fn().mockReturnValue(new Map()),
  }),
  serverMessagesEngine: vi.fn().mockResolvedValue([{ content: 'test', role: 'user' }]),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    isConfigured: false,
    queryDeviceList: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

vi.mock('model-bank', async (importOriginal) => {
  const actual = await importOriginal<typeof ModelBankModule>();
  return {
    ...actual,
    LOBE_DEFAULT_MODEL_LIST: [
      {
        abilities: { functionCall: true, video: false, vision: true },
        id: 'gpt-4',
        providerId: 'openai',
      },
    ],
  };
});

const createInteractiveParams = (prompt = 'please hurry') => ({
  agentId: 'agent-1',
  appContext: { topicId: 'topic-1' },
  interactiveStart: true,
  prompt,
});

const topicWithMarker = (operationId: string) => ({
  id: 'topic-1',
  metadata: { runningOperation: { assistantMessageId: 'asst-old', operationId } },
});

/**
 * Regression: a composer send that starts a new run on a topic must retire the
 * foreground run still holding `runningOperation`. The client picks only one
 * op as `replacesOperationId`; when it picks an older, already-stopping op, the
 * live marker holder used to keep running next to the new run. Both then read
 * the same topic, interleave writes, and break each other's prompt cache.
 */
describe('AiAgentService.execAgent - supersede running foreground operation', () => {
  let service: AiAgentService;
  let interruptTask: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateOperation.mockResolvedValue({
      autoStarted: true,
      messageId: 'queue-msg-1',
      operationId: 'op-123',
      success: true,
    });
    mockMessageQuery.mockReset().mockResolvedValue([]);
    mockMessageCreate.mockImplementation(async (payload: { role: string }) => ({
      id: payload.role === 'user' ? 'user-msg-1' : 'assistant-msg-1',
    }));
    mockGetLatestSpineMessageId.mockResolvedValue('spine-head-1');
    mockGetLatestNonToolMessageId.mockResolvedValue(undefined);
    mockTryReserve.mockResolvedValue(true);
    mockReleaseReservation.mockResolvedValue(undefined);
    mockFindTopicById.mockResolvedValue(topicWithMarker('op-live'));
    mockFindOperationById.mockImplementation(async (id: string) => ({
      id,
      status: 'running',
      userId: 'test-user-id',
      topicId: 'topic-1',
      trigger: 'chat',
    }));
    mockIsOperationInterrupted.mockResolvedValue(false);
    mockMergeMetadata.mockResolvedValue(true);

    service = new AiAgentService({} as any, 'test-user-id');
    interruptTask = vi.spyOn(service, 'interruptTask').mockResolvedValue({ success: true });
  });

  it('interrupts the live marker holder when the client replaced a different operation', async () => {
    await service.execAgent({
      agentId: 'agent-1',
      appContext: { topicId: 'topic-1' },
      interactiveStart: true,
      prompt: 'please hurry',
      replacesOperationId: 'op-stopping',
    });

    expect(interruptTask).toHaveBeenCalledWith({ operationId: 'op-stopping', topicId: 'topic-1' });
    expect(interruptTask).toHaveBeenCalledWith({ operationId: 'op-live', topicId: 'topic-1' });
  });

  it('ignores a replaced operation that is not on this topic', async () => {
    mockFindOperationById.mockImplementation(async (id: string) =>
      id === 'op-foreign'
        ? null
        : { id, status: 'running', topicId: 'topic-1', trigger: 'chat', userId: 'test-user-id' },
    );

    await service.execAgent({
      agentId: 'agent-1',
      appContext: { topicId: 'topic-1' },
      interactiveStart: true,
      prompt: 'please hurry',
      replacesOperationId: 'op-foreign',
    });

    expect(interruptTask).not.toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-foreign' }),
    );
    expect(mockTryReserve).toHaveBeenCalledWith(
      'topic-1',
      expect.any(String),
      expect.objectContaining({ replacesOperationId: undefined }),
    );
  });

  it('refuses the send when a replaced device run does not confirm it exited', async () => {
    interruptTask.mockResolvedValue({ deviceCancellationConfirmed: false, success: false });

    await expect(
      service.execAgent({
        agentId: 'agent-1',
        appContext: { topicId: 'topic-1' },
        interactiveStart: true,
        prompt: 'please hurry',
        replacesOperationId: 'op-stopping',
      }),
    ).rejects.toThrow('Replaced heterogeneous agent process did not confirm termination');
    expect(mockTryReserve).not.toHaveBeenCalled();
  });

  it('interrupts the live marker holder when the client sent no replacement', async () => {
    await service.execAgent(createInteractiveParams());

    expect(interruptTask).toHaveBeenCalledTimes(1);
    expect(interruptTask).toHaveBeenCalledWith({ operationId: 'op-live', topicId: 'topic-1' });
  });

  it('gives the new run the text the stopped run saved after the turn was placed', async () => {
    const conversation = (answer: string) => [
      { content: 'Question', id: 'msg-user', role: 'user' },
      { content: answer, id: 'msg-answer', parentId: 'msg-user', role: 'assistant' },
    ];
    mockMessageQuery
      .mockResolvedValueOnce(conversation('Half an'))
      .mockResolvedValue(conversation('Half an answer'));

    await service.execAgent(createInteractiveParams());

    const { initialMessages } = mockCreateOperation.mock.calls[0][0];
    expect(initialMessages[1]).toMatchObject({ content: 'Half an answer' });
  });

  it('does not interrupt the marker holder twice when it is the replaced operation', async () => {
    await service.execAgent({
      agentId: 'agent-1',
      appContext: { topicId: 'topic-1' },
      interactiveStart: true,
      prompt: 'please hurry',
      replacesOperationId: 'op-live',
    });

    expect(interruptTask).toHaveBeenCalledTimes(1);
  });

  it('interrupts a running onboarding holder, which also comes from the composer', async () => {
    mockFindOperationById.mockResolvedValue({
      id: 'op-live',
      status: 'running',
      trigger: 'onboarding',
      userId: 'test-user-id',
    });

    await service.execAgent(createInteractiveParams());

    expect(interruptTask).toHaveBeenCalledWith({ operationId: 'op-live', topicId: 'topic-1' });
  });

  // A task-result wakeup runs on the main spine with `task_callback`. The client
  // never started it, so it cannot queue the send behind it; leaving both live
  // forked the conversation and hid the user's message on the losing branch.
  it('interrupts a running task_callback holder on the main spine', async () => {
    mockFindOperationById.mockResolvedValue({
      id: 'op-live',
      status: 'running',
      topicId: 'topic-1',
      trigger: 'task_callback',
      userId: 'test-user-id',
    });

    await service.execAgent(createInteractiveParams());

    expect(interruptTask).toHaveBeenCalledWith({ operationId: 'op-live', topicId: 'topic-1' });
    expect(mockMergeMetadata).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        supersede: expect.objectContaining({ supersededOperationId: 'op-live' }),
      }),
    );
  });

  it('leaves a device-hosted heterogeneous holder to the replacement path', async () => {
    mockFindTopicById.mockResolvedValue({
      id: 'topic-1',
      metadata: {
        runningOperation: { deviceId: 'dev-1', heteroType: 'claude-code', operationId: 'op-live' },
      },
    });

    await service.execAgent(createInteractiveParams());

    expect(interruptTask).not.toHaveBeenCalled();
  });

  // Workspace topics are shared: a teammate's send used to interrupt the run
  // its starter was driving, because the holder was retired regardless of owner.
  it("refuses the send instead of interrupting another member's running holder", async () => {
    mockFindOperationById.mockResolvedValue({
      id: 'op-live',
      status: 'running',
      topicId: 'topic-1',
      trigger: 'chat',
      updatedAt: new Date(),
      userId: 'teammate-id',
    });

    await expect(service.execAgent(createInteractiveParams('keep going'))).rejects.toBeInstanceOf(
      ForeignLiveRunError,
    );

    expect(interruptTask).not.toHaveBeenCalled();
    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(mockReleaseReservation).toHaveBeenCalled();
  });

  it("does not interrupt another member's run named as the replaced operation", async () => {
    mockFindOperationById.mockResolvedValue({
      id: 'op-live',
      status: 'running',
      topicId: 'topic-1',
      trigger: 'chat',
      updatedAt: new Date(),
      userId: 'teammate-id',
    });

    await expect(
      service.execAgent({
        agentId: 'agent-1',
        appContext: { topicId: 'topic-1' },
        interactiveStart: true,
        prompt: 'keep going',
        replacesOperationId: 'op-live',
      }),
    ).rejects.toBeInstanceOf(ForeignLiveRunError);

    expect(interruptTask).not.toHaveBeenCalled();
  });

  it("retires another member's run whose lease froze, which nothing would otherwise settle", async () => {
    mockFindOperationById.mockResolvedValue({
      id: 'op-live',
      status: 'running',
      topicId: 'topic-1',
      trigger: 'chat',
      updatedAt: new Date(Date.now() - 10 * 60_000),
      userId: 'teammate-id',
    });

    await service.execAgent(createInteractiveParams('keep going'));

    expect(interruptTask).toHaveBeenCalledWith({ operationId: 'op-live', topicId: 'topic-1' });
  });

  it("refuses the send next to another member's live device-hosted run", async () => {
    mockFindTopicById.mockResolvedValue({
      id: 'topic-1',
      metadata: {
        runningOperation: {
          assistantMessageId: 'asst-old',
          heteroType: 'claude-code',
          operationId: 'op-live',
        },
      },
    });
    mockFindOperationById.mockResolvedValue({
      id: 'op-live',
      status: 'running',
      topicId: 'topic-1',
      trigger: 'chat',
      updatedAt: new Date(Date.now() - 20 * 60_000),
      userId: 'teammate-id',
    });

    await expect(
      service.execAgent({
        agentId: 'agent-1',
        appContext: { topicId: 'topic-1' },
        interactiveStart: true,
        prompt: 'keep going',
        replacesOperationId: 'op-live',
      }),
    ).rejects.toBeInstanceOf(ForeignLiveRunError);

    expect(interruptTask).not.toHaveBeenCalled();
  });

  it.each([
    ['a finished marker holder', { status: 'done', trigger: 'chat' }],
    ['a parked marker holder', { status: 'waiting_for_human', trigger: 'chat' }],
    ['a cron marker holder', { status: 'running', trigger: 'cron' }],
    ['a task marker holder', { status: 'running', trigger: 'task' }],
  ])('leaves %s alone', async (_, operation) => {
    mockFindOperationById.mockResolvedValue({ id: 'op-live', ...operation });

    await service.execAgent(createInteractiveParams());

    expect(interruptTask).not.toHaveBeenCalled();
  });

  // Each is a round trip between the user and the run.
  it('reads the topic once where the Go engine is not deployed, and once more where it is', async () => {
    mockFindTopicById.mockResolvedValue({ id: 'topic-1', metadata: {} });
    await service.execAgent(createInteractiveParams());
    expect(mockFindTopicById).toHaveBeenCalledTimes(1);

    mockFindTopicById.mockClear();
    deployGo();
    await service.execAgent(createInteractiveParams()).finally(() => vi.unstubAllEnvs());
    expect(mockFindTopicById).toHaveBeenCalledTimes(2);
  });

  it('records a client_missed supersede with the client snapshot on the new run', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const clientRunSnapshot = {
      operations: [{ operationId: 'op-old', status: 'success' }],
      replacesOperationId: 'op-stopping',
    };

    const result = await service.execAgent({
      agentId: 'agent-1',
      appContext: { topicId: 'topic-1' },
      clientRunSnapshot,
      interactiveStart: true,
      prompt: 'please hurry',
    });

    expect(mockMergeMetadata).toHaveBeenCalledWith(result.operationId, {
      supersede: {
        client: clientRunSnapshot,
        kind: 'client_missed',
        supersededAt: expect.any(String),
        supersededOperationId: 'op-live',
      },
    });
    expect(warn).toHaveBeenCalledWith(
      '[execAgent] client missed a running foreground operation',
      expect.objectContaining({ supersededOperationId: 'op-live', topicId: 'topic-1' }),
    );
    warn.mockRestore();
  });

  it('records an already_stopping supersede without warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockIsOperationInterrupted.mockResolvedValue(true);

    await service.execAgent(createInteractiveParams());

    expect(mockMergeMetadata).toHaveBeenCalledWith(expect.any(String), {
      supersede: expect.objectContaining({ kind: 'already_stopping' }),
    });
    expect(warn).not.toHaveBeenCalledWith(
      '[execAgent] client missed a running foreground operation',
      expect.anything(),
    );
    warn.mockRestore();
  });

  it('does not fail the send when recording the supersede fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockMergeMetadata.mockRejectedValue(new Error('db down'));

    const result = await service.execAgent(createInteractiveParams());

    expect(result.success).toBe(true);
    error.mockRestore();
  });

  it('still supersedes when the interrupt state cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockIsOperationInterrupted.mockRejectedValue(new Error('redis down'));

    const result = await service.execAgent(createInteractiveParams());

    expect(result.success).toBe(true);
    expect(interruptTask).toHaveBeenCalledWith({ operationId: 'op-live', topicId: 'topic-1' });
    expect(mockMergeMetadata).toHaveBeenCalledWith(result.operationId, {
      supersede: expect.objectContaining({ kind: 'unknown' }),
    });
    error.mockRestore();
  });

  it('starts the new run and warns when the supersede is not confirmed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    interruptTask.mockResolvedValue({ success: false });

    const result = await service.execAgent(createInteractiveParams());

    expect(result.success).toBe(true);
    expect(warn).toHaveBeenCalledWith('[execAgent] supersede of %s was not confirmed', 'op-live', {
      topicId: 'topic-1',
    });
    warn.mockRestore();
  });

  it('records nothing when no run was superseded', async () => {
    mockFindOperationById.mockResolvedValue({ id: 'op-live', status: 'done', trigger: 'chat' });

    await service.execAgent(createInteractiveParams());

    expect(mockMergeMetadata).not.toHaveBeenCalled();
  });

  it('keeps non-interactive starts on the existing path', async () => {
    await service.execAgent({
      agentId: 'agent-1',
      appContext: { topicId: 'topic-1' },
      prompt: 'task callback',
    });

    expect(interruptTask).not.toHaveBeenCalled();
  });
});
