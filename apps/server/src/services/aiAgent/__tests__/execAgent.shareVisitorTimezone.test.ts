import { RequestTrigger } from '@lobechat/types';
import type * as ModelBankModule from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiAgentService } from '../index';

const fees = vi.hoisted(() => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
}));
const slots = vi.hoisted(() => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => fees);
vi.mock('@/server/services/agentRuntime/runSlots', () => slots);

const { mockCreateOperation, mockGetAgentConfig, mockGetUserSettings, mockMessageCreate } =
  vi.hoisted(() => ({
    mockCreateOperation: vi.fn(),
    mockGetAgentConfig: vi.fn(),
    mockGetUserSettings: vi.fn(),
    mockMessageCreate: vi.fn(),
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
      update: vi.fn().mockResolvedValue({}),
    };
  }),
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: vi.fn(),
      queryAgents: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: mockGetAgentConfig,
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
      releaseTaskCallbackReservation: vi.fn().mockResolvedValue(undefined),
      tryReserveTaskCallback: vi.fn().mockResolvedValue(true),
      create: vi.fn().mockResolvedValue({ id: 'topic-1' }),
      findById: vi.fn().mockResolvedValue(null),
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

// `UserModel` here is what actually resolves `userTimezone`. Constructed with
// the userId it was called with, so the test can distinguish "read the
// creator's settings" from "read the visitor's settings" purely by which id
// the call site passed in.
vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn().mockImplementation(function (_db: unknown, userId: string) {
    return {
      getUserPreference: vi.fn().mockResolvedValue({}),
      getUserSettings: () => mockGetUserSettings(userId),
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

// The share path's atomic cap reservations open real DB transactions — stub
// them so the forced-headless test below can drive execAgent with a bare mock db.
vi.mock('@/business/server/agent-share/gate', () =>
  import('@/server/services/aiAgent/shareGate/testSlots').then((m) => m.shareGateSlot()),
);
vi.mock('@/business/server/agent-share/runtime', () => ({
  resolveShareAutoAgentGrants: vi.fn(async (gate) => gate),
  reserveShareVisitorTopic: vi.fn().mockResolvedValue({ id: 'topic-1' }),
  reserveShareVisitorTurn: vi.fn().mockResolvedValue({ id: 'msg-1' }),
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

describe('AiAgentService.execAgent - share-visitor identity', () => {
  let service: AiAgentService;
  const mockDb = {} as any;
  const creatorId = 'creator-1';
  const visitorId = 'visitor-1';
  const shareGate = {
    agentId: 'agent-1',
    canUseDevice: false,
    shareConfig: { toolGrants: [] },
    shareId: 'share-1',
    visitorUserId: visitorId,
  };
  const startVisitorRun = (workspaceId: string | null) =>
    service.execAgent({
      agentId: 'agent-1',
      prompt: 'Hello',
      runSlotHolderId: 'channel:job-1',
      shareGate: { ...shareGate, visitorScope: { provider: 'visitor-provider', workspaceId } },
      trigger: RequestTrigger.AgentShare,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mockMessageCreate.mockResolvedValue({ id: 'msg-1' });
    mockCreateOperation.mockResolvedValue({
      autoStarted: true,
      messageId: 'queue-msg-1',
      operationId: 'op-123',
      success: true,
    });
    mockGetAgentConfig.mockResolvedValue({
      chatConfig: {},
      id: 'agent-1',
      model: 'gpt-4',
      plugins: [],
      provider: 'openai',
      systemRole: '',
    });
    mockGetUserSettings.mockImplementation(function (userId: string) {
      return Promise.resolve({
        general: { timezone: userId === creatorId ? 'America/Los_Angeles' : 'Asia/Tokyo' },
      });
    });
    service = new AiAgentService(mockDb, creatorId);
  });

  it('reads the timezone from the CREATOR when the run is not a share-visitor run', async () => {
    await service.execAgent({
      agentId: 'agent-1',
      prompt: 'Hello',
    });

    expect(mockCreateOperation).toHaveBeenCalledTimes(1);
    const callArgs = mockCreateOperation.mock.calls[0][0];
    expect(callArgs.userTimezone).toBe('America/Los_Angeles');
  });

  it('reads the timezone from the VISITOR, not the creator, on a share-visitor run', async () => {
    // The creator's timezone must never leak into a link visitor's session-date
    // placeholder — the visitor is the person actually conversing.
    await service.execAgent({
      agentId: 'agent-1',
      prompt: 'Hello',
      shareGate,
    });

    expect(mockCreateOperation).toHaveBeenCalledTimes(1);
    const callArgs = mockCreateOperation.mock.calls[0][0];
    expect(callArgs.userTimezone).toBe('Asia/Tokyo');
    expect(slots.acquireAgentRunSlot).not.toHaveBeenCalled();
    expect(fees.holdAgentRunFee).toHaveBeenCalledWith(
      expect.objectContaining({
        agentShare: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: visitorId },
        userId: creatorId,
      }),
    );
  });

  it('returns the original Channel lease when the visitor cannot afford the fee', async () => {
    fees.holdAgentRunFee.mockRejectedValueOnce(new Error('insufficient'));
    await expect(startVisitorRun(null)).rejects.toThrow('insufficient');
    expect(mockCreateOperation).not.toHaveBeenCalled();
    expect(slots.releaseAgentRunSlot).toHaveBeenCalledExactlyOnceWith(
      { userId: visitorId, workspaceId: null },
      'channel:job-1',
    );
    expect(fees.releaseAgentRunFee).not.toHaveBeenCalled();
  });

  it('holds and rolls back a personal visitor fee and slot without changing the executor', async () => {
    mockCreateOperation.mockRejectedValueOnce(new Error('dispatch failed'));
    await expect(startVisitorRun(null)).resolves.toMatchObject({
      error: 'dispatch failed',
      success: false,
    });

    const owner = { userId: visitorId, workspaceId: null };
    expect(slots.acquireAgentRunSlot).toHaveBeenCalledWith({
      enforce: true,
      holderId: 'channel:job-1',
      owner,
    });
    const [{ operationId, userId }] = mockCreateOperation.mock.calls[0];
    expect(userId).toBe(creatorId);
    expect(slots.rebindAgentRunSlot).toHaveBeenCalledWith(owner, 'channel:job-1', operationId);
    expect(slots.releaseAgentRunSlot).toHaveBeenCalledWith(owner, operationId);
    const [{ holderId }] = fees.holdAgentRunFee.mock.calls[0];
    expect(fees.holdAgentRunFee).toHaveBeenCalledWith({
      holderId,
      model: 'gpt-4',
      provider: 'visitor-provider',
      userId: visitorId,
      visitorShare: {
        agentId: 'agent-1',
        shareId: 'share-1',
        visitorUserId: visitorId,
        workspaceId: null,
      },
    });
    expect(fees.rebindAgentRunFee).toHaveBeenCalledWith(visitorId, holderId, operationId);
    expect(fees.releaseAgentRunFee).toHaveBeenCalledWith(visitorId, operationId);
  });

  it('uses the conversation Workspace slot and no personal fee for a member', async () => {
    await startVisitorRun('visitor-workspace');
    const owner = { userId: visitorId, workspaceId: 'visitor-workspace' };
    expect(slots.acquireAgentRunSlot).toHaveBeenCalledWith({
      enforce: true,
      holderId: 'channel:job-1',
      owner,
    });
    expect(mockCreateOperation.mock.calls[0][0].agentShareVisitor).toMatchObject({
      visitorScope: { provider: 'visitor-provider', workspaceId: 'visitor-workspace' },
      visitorUserId: visitorId,
    });
    expect(slots.rebindAgentRunSlot).toHaveBeenCalledWith(
      owner,
      'channel:job-1',
      expect.any(String),
    );
    expect(slots.releaseAgentRunSlot).not.toHaveBeenCalled();
    expect(fees.holdAgentRunFee).not.toHaveBeenCalled();
  });
});
