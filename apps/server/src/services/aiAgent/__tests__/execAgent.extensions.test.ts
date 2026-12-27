import type * as ModelBankModule from 'model-bank';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiAgentService } from '../index';

const { mockResolveExecAgentExtensions } = vi.hoisted(() => ({
  mockResolveExecAgentExtensions: vi.fn(),
}));

vi.mock('@/business/server/execAgentExtensions', () => ({
  resolveExecAgentExtensions: mockResolveExecAgentExtensions,
}));

const {
  mockCreateOperation,
  mockCreateServerAgentToolsEngine,
  mockMessageCreate,
  mockMessageUpdate,
} = vi.hoisted(() => ({
  mockCreateOperation: vi.fn(),
  mockCreateServerAgentToolsEngine: vi.fn().mockReturnValue({
    generateToolsDetailed: vi.fn().mockReturnValue({ enabledToolIds: [], tools: [] }),
    getEnabledPluginManifests: vi.fn().mockReturnValue(new Map()),
  }),
  mockMessageCreate: vi.fn(),
  mockMessageUpdate: vi.fn(),
}));

const { mockDeviceProxy } = vi.hoisted(() => ({
  mockDeviceProxy: {
    isConfigured: false,
    queryDeviceList: vi.fn().mockResolvedValue([]),
    queryDeviceSystemInfo: vi.fn().mockResolvedValue(undefined),
    // Present so a send-path regression that probes the device shows up as a
    // failed assertion rather than a "not a function" crash.
    statPath: vi.fn().mockResolvedValue({ exists: true, isDirectory: true }),
  },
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
      getLatestNonToolMessageId: vi.fn().mockResolvedValue(undefined),
      getLatestSpineMessageId: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue([]),
      update: mockMessageUpdate,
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

const topicMock = {
  create: vi.fn().mockResolvedValue({ id: 'topic-1', metadata: undefined }),
  findById: vi.fn().mockResolvedValue(undefined),
  releaseTaskCallbackReservation: vi.fn().mockResolvedValue(undefined),
  // A run that continues a topic reads its stored conversation mode.
  resolveConversationMode: vi.fn(async (_topicId: string, fallback: string) => fallback),
  tryReserveTaskCallback: vi.fn().mockResolvedValue(true),
  updateMetadata: vi.fn().mockResolvedValue(undefined),
};
vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return topicMock;
  }),
}));

const { mockResolveProjectDirectory, mockResolveProjectDirectoryForTopic } = vi.hoisted(() => ({
  mockResolveProjectDirectory: vi.fn(),
  mockResolveProjectDirectoryForTopic: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/database/models/projectWorkingDirectory', () => ({
  ProjectWorkingDirectoryModel: vi.fn().mockImplementation(function () {
    return {
      resolve: mockResolveProjectDirectory,
      resolveForTopic: mockResolveProjectDirectoryForTopic,
    };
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

vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {
      createOperation: mockCreateOperation,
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
  createServerAgentToolsEngine: mockCreateServerAgentToolsEngine,
  serverMessagesEngine: vi.fn().mockResolvedValue([{ content: 'test', role: 'user' }]),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: mockDeviceProxy,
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

// The deployment parameters of a new conversation (`lh topic send --new --ext`).
describe('AiAgentService.execAgent - extensions', () => {
  let service: AiAgentService;
  const mockDb = {} as any;
  const userId = 'test-user-id';
  const runAccount = { heteroRunAccount: { accountId: 'plan-1', deviceId: 'device-001' } };

  beforeEach(() => {
    vi.clearAllMocks();
    topicMock.create.mockResolvedValue({ id: 'topic-1', metadata: undefined });
    topicMock.findById.mockResolvedValue(undefined);
    topicMock.updateMetadata.mockResolvedValue(undefined);
    mockMessageCreate.mockResolvedValue({ id: 'msg-1' });
    mockMessageUpdate.mockResolvedValue({});
    mockCreateOperation.mockResolvedValue({
      autoStarted: true,
      messageId: 'queue-msg-1',
      operationId: 'op-123',
      success: true,
    });
    mockDeviceProxy.isConfigured = false;
    mockDeviceProxy.queryDeviceList.mockResolvedValue([]);
    mockResolveExecAgentExtensions.mockResolvedValue({});

    service = new AiAgentService(mockDb, userId);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('does not ask the deployment when the run carries none', async () => {
    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });

    expect(mockResolveExecAgentExtensions).not.toHaveBeenCalled();
    expect(topicMock.create).toHaveBeenCalled();
  });

  it('creates the new topic with the metadata the deployment derives from them', async () => {
    mockResolveExecAgentExtensions.mockResolvedValue({ topicMetadata: runAccount });

    await service.execAgent({
      agentId: 'agent-1',
      deviceId: 'device-001',
      extensions: { runAccount: 'plan-1' },
      prompt: 'Hello',
    });

    expect(mockResolveExecAgentExtensions).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-1',
        deviceId: 'device-001',
        extensions: { runAccount: 'plan-1' },
        userId,
      }),
    );
    expect(topicMock.create.mock.calls[0][0].metadata).toMatchObject({
      ...runAccount,
      // The server's own keys still land beside them.
      boundDeviceId: 'device-001',
    });
  });

  // ROOT CAUSE:
  //
  // The hook was handed the requested device even when a fixed non-device
  // target dropped it, so a deployment validated (and recorded) an account for
  // a machine the topic never runs on.
  it('is handed only the device the topic is bound to, not one a fixed target drops', async () => {
    const { AgentService } = await import('@/server/services/agent');
    const defaultImplementation = vi.mocked(AgentService).getMockImplementation();
    vi.mocked(AgentService).mockImplementation(function () {
      return {
        getAgentConfig: vi.fn().mockResolvedValue({
          agencyConfig: { executionTarget: 'sandbox', executionTargetSelectionPolicy: 'fixed' },
          chatConfig: {},
          files: [],
          id: 'agent-1',
          knowledgeBases: [],
          model: 'gpt-4',
          plugins: [],
          provider: 'openai',
          systemRole: 'You are a helpful assistant',
        }),
      } as any;
    });
    try {
      service = new AiAgentService(mockDb, userId, { workspaceId: 'workspace-1' });

      await service.execAgent({
        agentId: 'agent-1',
        deviceId: 'device-001',
        extensions: { runAccount: 'plan-1' },
        prompt: 'Hello',
      });

      expect(mockResolveExecAgentExtensions).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: undefined }),
      );
    } finally {
      vi.mocked(AgentService).mockImplementation(defaultImplementation!);
    }
  });

  it('refuses the run before anything is written when the deployment refuses them', async () => {
    mockResolveExecAgentExtensions.mockResolvedValue({ refusal: 'Unknown coding plan account.' });

    await expect(
      service.execAgent({
        agentId: 'agent-1',
        extensions: { runAccount: 'nope' },
        prompt: 'Hello',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Unknown coding plan account.' });

    expect(topicMock.create).not.toHaveBeenCalled();
    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(mockCreateOperation).not.toHaveBeenCalled();
  });

  it('is ignored when the run continues an existing topic', async () => {
    topicMock.findById.mockResolvedValue({ agentId: 'agent-1', id: 'topic-existing' });

    await service.execAgent({
      agentId: 'agent-1',
      appContext: { topicId: 'topic-existing' },
      extensions: { runAccount: 'plan-1' },
      prompt: 'Hello',
    });

    expect(mockResolveExecAgentExtensions).not.toHaveBeenCalled();
    expect(topicMock.create).not.toHaveBeenCalled();
  });
});
