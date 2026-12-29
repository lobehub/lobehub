import { ChannelApiName, ChannelIdentifier, DEFAULT_AGENT_CONFIG } from '@lobechat/const';
import type * as ModelBankModule from 'model-bank';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createServerAgentToolsEngine } from '@/server/modules/Mecha';

import { AiAgentService } from '../index';
import { buildToolSet, toolName } from '../shareGate/testUtils';

// Use vi.hoisted to ensure mock functions are available before vi.mock runs
const { mockMessageCreate, mockMessageQuery, mockCreateOperation, mockTopicFindById } = vi.hoisted(
  () => ({
    mockCreateOperation: vi.fn(),
    mockMessageCreate: vi.fn(),
    mockMessageQuery: vi.fn(),
    mockTopicFindById: vi.fn(),
  }),
);

const { mockAgentVisibility, ownerReads } = vi.hoisted(() => ({
  mockAgentVisibility: vi.fn(),
  ownerReads: {
    agentConfig: vi.fn(),
    composio: vi.fn().mockResolvedValue([]),
    connectors: vi.fn().mockResolvedValue([]),
    devices: vi.fn().mockResolvedValue([]),
    documents: vi.fn().mockResolvedValue(false),
    mailboxes: vi.fn().mockResolvedValue([]),
    oversizedFiles: vi.fn().mockResolvedValue(false),
    plugins: vi.fn().mockResolvedValue([]),
    skills: vi.fn().mockResolvedValue([]),
  },
}));

// Mock trusted client to avoid server-side env access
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
      query: mockMessageQuery,
      update: vi.fn().mockResolvedValue({}),
    };
  }),
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: ownerReads.agentConfig,
      getAgentConfigById: ownerReads.agentConfig,
      getAgentVisibilityMeta: mockAgentVisibility,
      queryAgents: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: ownerReads.agentConfig.mockResolvedValue({
        chatConfig: {},
        files: [{ enabled: true, id: 'owner-file' }],
        id: 'agent-1',
        knowledgeBases: [{ enabled: true, id: 'owner-knowledge' }],
        model: 'gpt-4',
        name: 'Owner-only name',
        plugins: ['owner-skill'],
        provider: 'openai',
        systemRole: 'You are a helpful assistant',
        userId: 'test-user-id',
      }),
    };
  }),
}));

vi.mock('@/database/models/user', () => ({
  UserModel: class {
    constructor(
      _db: unknown,
      private readonly id: string,
    ) {}

    async getUserSettings() {
      return {
        general:
          this.id === 'visitor-1'
            ? { responseLanguage: 'ja-JP', timezone: 'Asia/Tokyo' }
            : { responseLanguage: 'fr-FR', timezone: 'Europe/Paris' },
        memory: { enabled: true },
      };
    }

    async getUserPreference() {
      return { lab: { enableSelfLearning: true } };
    }
  },
}));

vi.mock('@/database/models/plugin', () => ({
  PluginModel: vi.fn().mockImplementation(function () {
    return {
      query: ownerReads.plugins,
    };
  }),
}));

vi.mock('@/database/models/agentAccount', () => ({
  AgentAccountModel: class {
    query = ownerReads.mailboxes;
  },
}));
vi.mock('@/database/models/document', () => ({
  DocumentModel: class {
    hasFileDocumentsOverChars = ownerReads.oversizedFiles;
  },
}));
vi.mock('@/database/models/connector', () => ({
  ConnectorModel: class {
    resolveToolSets = ownerReads.connectors;
  },
}));
vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: class {
    hasDocuments = ownerReads.documents;
  },
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function (
    _db: unknown,
    _userId: string,
    _workspaceId?: string,
    _fts?: unknown,
    options?: { includeShareVisitor?: boolean },
  ) {
    return {
      includesShareVisitors: options?.includeShareVisitor ?? false,
      resolveConversationMode: vi.fn(async (_topicId: string, fallback: string) => fallback),
      releaseTaskCallbackReservation: vi.fn().mockResolvedValue(undefined),
      tryReserveTaskCallback: vi.fn().mockResolvedValue(true),
      create: vi.fn().mockResolvedValue({ id: 'topic-new' }),
      findById: mockTopicFindById,
      updateMetadata: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

// Real implementation wraps the create in a `db.transaction(...)` for
// per-visitor cap enforcement — irrelevant to the read-side guard under test
// here, and `mockDb = {}` has no `transaction`. Delegate straight to the
// underlying model methods so a share-gated run in these tests exercises the
// same message-creation call the non-share path does.
vi.mock('@/business/server/agent-share/gate', () =>
  import('@/server/services/aiAgent/shareGate/testSlots').then((m) => m.shareGateSlot()),
);
vi.mock('@/business/server/agent-share/runtime', () => ({
  resolveShareAutoAgentGrants: vi.fn(async (gate) => gate),
  // Not exercised by these tests (they all target an existing topic), but
  // stubbed so an accidental new-topic share run doesn't hit `db.transaction`.
  reserveShareVisitorTopic: vi.fn().mockResolvedValue({ id: 'topic-shared-new' }),
  reserveShareVisitorTurn: vi.fn(function (_params, createParams, id) {
    return mockMessageCreate(createParams, id);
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
      getLobehubSkillManifests: ownerReads.skills,
    };
  }),
}));

vi.mock('@/server/services/composio', () => ({
  ComposioService: vi.fn().mockImplementation(function () {
    return {
      getComposioManifests: ownerReads.composio,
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

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      getFileAccessUrl: async (file: { url?: string | null }) => `https://signed/${file.url}`,
      uploadFromUrl: vi.fn(),
    };
  }),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    isConfigured: true,
    queryDeviceList: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({
  getScopedOnlineDevices: ownerReads.devices,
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

describe('AiAgentService.execAgent - topic history loading', () => {
  let service: AiAgentService;
  const mockDb = {} as any;
  const userId = 'test-user-id';

  beforeEach(() => {
    vi.clearAllMocks();
    mockMessageCreate.mockClear();
    mockMessageQuery.mockClear();
    mockCreateOperation.mockClear();
    mockTopicFindById.mockClear();

    mockMessageCreate.mockResolvedValue({ id: 'msg-1' });
    mockCreateOperation.mockResolvedValue({
      autoStarted: true,
      messageId: 'queue-msg-1',
      operationId: 'op-123',
      success: true,
    });
    mockTopicFindById.mockResolvedValue(undefined);
    mockAgentVisibility.mockResolvedValue({ slug: null, userId, visibility: 'private' });

    service = new AiAgentService(mockDb, userId);
  });

  afterEach(() => {
    mockMessageCreate.mockClear();
    mockMessageQuery.mockClear();
    mockCreateOperation.mockClear();
    mockTopicFindById.mockClear();
  });

  describe('when topicId is provided (follow-up message in existing thread)', () => {
    it('should load history messages from the topic and include them in initialMessages', async () => {
      // Simulate existing conversation history in the topic
      const existingMessages = [
        {
          content: '你看得见这个引用吗',
          id: 'msg-prev-1',
          imageList: [{ alt: 'a.png', id: 'file-1', url: 'files/a.png' }],
          role: 'user',
        },
        {
          content: '你好！是的，我可以看到你的消息。',
          id: 'msg-prev-2',
          parentId: 'msg-prev-1',
          role: 'assistant',
        },
      ];
      mockMessageQuery.mockResolvedValue(existingMessages);

      await service.execAgent({
        agentId: 'agent-1',
        appContext: { topicId: 'topic-existing' },
        prompt: '你能复述我说的第一句话吗',
      });

      // The topic is read once, to place the new turn, and that read is the history.
      // `allowShareVisitor` must be false for a non-share run: it must not opt out of the
      // creator-facing agent-share exclusion.
      expect(mockMessageQuery).toHaveBeenCalledTimes(1);
      expect(mockMessageQuery).toHaveBeenCalledWith(
        expect.objectContaining({ topicId: 'topic-existing' }),
        expect.objectContaining({ allowShareVisitor: false }),
      );

      // Verify createOperation received all history messages + the new user message
      expect(mockCreateOperation).toHaveBeenCalled();
      const createOperationArgs = mockCreateOperation.mock.calls[0][0];
      const initialMessages = createOperationArgs.initialMessages;

      // Should contain the 2 history messages + 1 new user message = 3 total
      expect(initialMessages.length).toBe(3);
      expect(initialMessages[0]).toMatchObject({
        content: '你看得见这个引用吗',
        imageList: [{ url: 'https://signed/files/a.png' }],
        role: 'user',
      });
      expect(initialMessages[1]).toMatchObject({
        content: '你好！是的，我可以看到你的消息。',
        role: 'assistant',
      });
      expect(initialMessages[2]).toMatchObject({
        content: '你能复述我说的第一句话吗',
        role: 'user',
      });
    });
  });

  describe('when no topicId is provided (first message, new conversation)', () => {
    it('should only include the current user message in initialMessages', async () => {
      await service.execAgent({
        agentId: 'agent-1',
        prompt: 'Hello',
      });

      // createOperation should receive only the new user message
      expect(mockCreateOperation).toHaveBeenCalled();
      const createOperationArgs = mockCreateOperation.mock.calls[0][0];
      const initialMessages = createOperationArgs.initialMessages;

      expect(initialMessages.length).toBe(1);
      expect(initialMessages[0]).toMatchObject({ content: 'Hello', role: 'user' });
    });
  });

  describe('share-visitor topic guard', () => {
    // Visitor topics carry the CREATOR's own userId (billing attribution) plus
    // `senderId` set to the visitor — see `packages/database/src/utils/shareVisitor.ts`.
    // A non-share run must never be able to load one via a leaked/guessed topicId.
    const visitorTopic = { id: 'topic-visitor', model: null, senderId: 'visitor-1' };

    const isolatedRun = {
      agentConfigSnapshot: { ...DEFAULT_AGENT_CONFIG, model: 'gpt-4', provider: 'openai' },
      agentId: 'agent-1',
      appContext: { topicId: visitorTopic.id },
      exclusivePluginIds: [ChannelIdentifier],
      instructions: 'Answer the visitor.',
      isolatedVisitorUserId: visitorTopic.senderId,
      prompt: 'hi',
    };

    it('isolates the visitor from owner context and exposes only the Channel post schema', async () => {
      const connected = new AiAgentService(mockDb, userId, { includeShareVisitor: true });
      mockTopicFindById.mockResolvedValue({
        ...visitorTopic,
        agentId: 'agent-1',
        metadata: { boundDeviceId: 'private-device' },
        projectId: 'private-project',
      });
      mockMessageQuery.mockResolvedValue([
        {
          content: 'hello',
          id: 'prior',
          imageList: [{ id: 'file', url: 'private' }],
          metadata: { private: true },
          role: 'user',
        },
        { content: 'private tool output', id: 'tool', role: 'tool' },
      ]);
      const { enabledToolIds, manifestMap, tools } = buildToolSet([
        {
          apis: [
            { name: ChannelApiName.postMessage },
            { name: ChannelApiName.readMessages },
            { name: 'futureApi' },
          ],
          identifier: ChannelIdentifier,
        },
      ]);
      vi.mocked(createServerAgentToolsEngine).mockReturnValueOnce({
        generateToolsDetailed: () => ({ enabledToolIds, tools }),
        getEnabledPluginManifests: () => new Map(Object.entries(manifestMap)),
      } as unknown as ReturnType<typeof createServerAgentToolsEngine>);

      await connected.execAgent(isolatedRun);

      for (const [name, read] of Object.entries(ownerReads)) {
        expect.soft(read, name).not.toHaveBeenCalled();
      }
      const [op] = mockCreateOperation.mock.calls[0];
      expect(op.isolatedVisitorUserId).toBe('visitor-1');
      expect(op.initialMessages).toEqual([
        { content: 'hello', id: 'prior', role: 'user' },
        expect.objectContaining({ content: 'hi', role: 'user' }),
      ]);
      expect(op.agentShareVisitor).toBeUndefined();
      expect(op.userTimezone).toBe('Asia/Tokyo');
      expect(op.agentConfig.systemRole).toContain('Answer the visitor.');
      expect(op.agentConfig.systemRole).not.toContain('helpful assistant');
      expect(op.agentConfig.name).not.toBe('Owner-only name');
      expect(op.agentConfig.files).toEqual([]);
      expect(op.agentConfig.knowledgeBases).toEqual([]);
      expect(op.appContext.projectId).toBeUndefined();
      expect(op.activeDeviceId).toBeUndefined();
      expect(op.deviceAccessPolicy.canUseDevice).toBe(false);
      expect(op.operationSkillSet).toBeUndefined();
      expect(op.userMemory).toBeUndefined();
      expect(op.enableExpertise).toBe(false);
      expect(op.expertise).toBeUndefined();
      expect(Object.keys(op.toolSet.manifestMap)).toEqual([ChannelIdentifier]);
      expect(op.toolSet.manifestMap[ChannelIdentifier].api).toEqual([
        expect.objectContaining({ name: ChannelApiName.postMessage }),
      ]);
      expect(op.toolSet.tools).toMatchObject([
        {
          function: { name: toolName(ChannelIdentifier, ChannelApiName.postMessage) },
          type: 'function',
        },
      ]);
    });

    it('does not let an isolated visitor marker grant visitor-topic access', async () => {
      await expect(service.execAgent(isolatedRun)).rejects.toThrow(
        'Invalid isolated visitor dispatch',
      );
      expect(mockMessageCreate).not.toHaveBeenCalled();
    });

    it.each([
      { identity: null, workspaceId: undefined },
      { identity: { userId: 'other' }, workspaceId: undefined },
      { identity: { userId }, workspaceId: 'workspace-1' },
    ])(
      'rejects an isolated snapshot without a live, owned personal agent: %o',
      async ({ identity, workspaceId }) => {
        const connected = new AiAgentService(mockDb, userId, {
          includeShareVisitor: true,
          workspaceId,
        });
        mockTopicFindById.mockResolvedValue({ ...visitorTopic, agentId: isolatedRun.agentId });
        mockAgentVisibility.mockResolvedValue(identity);
        await expect(connected.execAgent(isolatedRun)).rejects.toThrow(/not found|owned personal/);
        expect(mockMessageQuery).not.toHaveBeenCalled();
        expect(mockMessageCreate).not.toHaveBeenCalled();
      },
    );

    it.each([
      { agentConfigSnapshot: undefined },
      { exclusivePluginIds: [ChannelIdentifier, 'another-tool'] },
      { fileIds: ['file'] },
    ])('refuses unsafe isolated dispatch options: %o', async (overrides) => {
      const connected = new AiAgentService(mockDb, userId, { includeShareVisitor: true });
      await expect(connected.execAgent({ ...isolatedRun, ...overrides })).rejects.toThrow(
        'Invalid isolated visitor dispatch',
      );
      expect(mockMessageCreate).not.toHaveBeenCalled();
    });

    it.each([{ agentId: 'other' }, { senderId: 'other' }, { senderId: null }])(
      'rejects a mismatched isolated topic before reading history or writing: %o',
      async (patch) => {
        const connected = new AiAgentService(mockDb, userId, { includeShareVisitor: true });
        mockTopicFindById.mockResolvedValue({ ...visitorTopic, agentId: 'agent-1', ...patch });
        await expect(connected.execAgent(isolatedRun)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect(mockMessageQuery).not.toHaveBeenCalled();
        expect(mockMessageCreate).not.toHaveBeenCalled();
      },
    );

    it('rejects a non-share run whose topicId resolves to a share-visitor topic', async () => {
      mockTopicFindById.mockResolvedValue(visitorTopic);

      await expect(
        service.execAgent({
          agentId: 'agent-1',
          appContext: { topicId: 'topic-visitor' },
          prompt: 'hi',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      // The guard must fail BEFORE any history read reaches the visitor
      // transcript.
      expect(mockMessageQuery).not.toHaveBeenCalled();
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });

    it("still allows the visitor's own authorized share run to load the same topic", async () => {
      mockTopicFindById.mockResolvedValue(visitorTopic);
      mockMessageQuery.mockResolvedValue([]);

      await service.execAgent({
        agentId: 'agent-1',
        appContext: { topicId: 'topic-visitor' },
        prompt: 'hi',
        shareGate: {
          agentId: 'agent-1',
          canUseDevice: false,
          shareConfig: { toolGrants: [] },
          shareId: 'share-1',
          visitorUserId: 'visitor-1',
        },
      });

      expect(mockCreateOperation).toHaveBeenCalled();
      // Authorized share run must opt into `allowShareVisitor` so it keeps
      // seeing its own transcript.
      expect(mockMessageQuery).toHaveBeenCalledWith(
        expect.objectContaining({ topicId: 'topic-visitor' }),
        expect.objectContaining({ allowShareVisitor: true }),
      );
    });

    it('allows a server entry point that opted its models in to visitor topics', async () => {
      // A Channel run of a personal Agent connected to a workspace group runs as
      // the Agent's owner with the requester as `senderId`, and constructs the
      // service with `includeShareVisitor`; the tRPC `execAgent` route never does.
      const connectedService = new AiAgentService(mockDb, userId, { includeShareVisitor: true });
      mockTopicFindById.mockResolvedValue(visitorTopic);
      mockMessageQuery.mockResolvedValue([]);

      await connectedService.execAgent({
        agentId: 'agent-1',
        appContext: { topicId: 'topic-visitor' },
        prompt: 'hi',
      });

      expect(mockCreateOperation).toHaveBeenCalled();
      expect(mockMessageQuery).toHaveBeenCalledWith(
        expect.objectContaining({ topicId: 'topic-visitor' }),
        expect.objectContaining({ allowShareVisitor: true }),
      );
    });
  });
});
