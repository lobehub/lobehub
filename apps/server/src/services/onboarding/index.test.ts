// @vitest-environment node
import { CURRENT_ONBOARDING_VERSION } from '@lobechat/const';
import { OnboardingUnderstandingRepository } from '@lobechat/database';
import { merge } from '@lobechat/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import { UserModel } from '@/database/models/user';
import { AgentService } from '@/server/services/agent';
import { UnderstandingSourceStore } from '@/server/services/understanding/sourceStore';

import { OnboardingService } from './index';

const AGENT_ONBOARDING_VERSION = 1;

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn(),
}));

vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn(),
}));

vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn(),
}));

vi.mock('@lobechat/database', () => ({
  OnboardingUnderstandingRepository: vi.fn(),
}));

vi.mock('@/server/services/understanding/sourceStore', () => ({
  UnderstandingSourceStore: vi.fn(),
}));

describe('OnboardingService', () => {
  const userId = 'user-1';

  let mockAgentModel: {
    getBuiltinAgent: ReturnType<typeof vi.fn>;
  };
  let mockAgentService: {
    getBuiltinAgent: ReturnType<typeof vi.fn>;
  };
  let mockDb: any;
  let mockTopicModel: {
    create: ReturnType<typeof vi.fn>;
    findById: ReturnType<typeof vi.fn>;
    findOwnTopicById: ReturnType<typeof vi.fn>;
    updateMetadata: ReturnType<typeof vi.fn>;
  };
  let persistedUserState: any;
  let persistedTopics: Record<string, any>;
  let mockSourceStore: {
    deleteSession: ReturnType<typeof vi.fn>;
  };
  let mockUnderstandingRepository: {
    removeForReset: ReturnType<typeof vi.fn>;
  };
  let mockUserModel: {
    getUserState: ReturnType<typeof vi.fn>;
    updateUser: ReturnType<typeof vi.fn>;
  };
  let transactionUpdateCalls: Array<{
    returning: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    table: unknown;
    where: ReturnType<typeof vi.fn>;
  }>;
  let transactionTopicUpdateRows: unknown[];

  beforeEach(() => {
    persistedUserState = {
      agentOnboarding: {
        version: CURRENT_ONBOARDING_VERSION,
      },
      fullName: undefined,
      interests: undefined,
      settings: { general: {} },
    };
    persistedTopics = {};
    transactionUpdateCalls = [];
    transactionTopicUpdateRows = [{ id: 'topic-1' }];

    mockDb = {
      transaction: vi.fn(async (callback) =>
        callback({
          update: vi.fn(function (table) {
            const returning = vi.fn(async () => transactionTopicUpdateRows);
            const where = vi.fn(() => ({ returning }));
            const set = vi.fn(function () {
              return { where };
            });

            transactionUpdateCalls.push({ returning, set, table, where });

            return { set };
          }),
        }),
      ),
    };

    mockUserModel = {
      getUserState: vi.fn(async () => persistedUserState),
      updateUser: vi.fn(async (patch) => {
        if ('agentOnboarding' in patch) {
          persistedUserState = {
            ...persistedUserState,
            ...patch,
            agentOnboarding: patch.agentOnboarding,
          };

          return;
        }

        persistedUserState = merge(persistedUserState, patch);
      }),
    };
    mockTopicModel = {
      create: vi.fn(async (params: { agentId: string; metadata?: any }) => {
        const topic = { agentId: params.agentId, id: 'topic-1', metadata: params.metadata };
        persistedTopics[topic.id] = topic;

        return topic;
      }),
      findById: vi.fn(async (id: string) => persistedTopics[id]),
      findOwnTopicById: vi.fn(async (id: string) => {
        const topic = persistedTopics[id];
        // Mirror the real predicate: creator-facing lookup hides share-visitor topics.
        if (!topic || topic.senderId) return undefined;
        return topic;
      }),
      // Mirrors TopicModel.updateMetadata's shallow + nested onboardingSession merge.
      updateMetadata: vi.fn(async (id: string, metadata: any) => {
        const existing = persistedTopics[id] ?? { id, metadata: undefined };
        const nextTopic = {
          ...existing,
          metadata: {
            ...existing.metadata,
            ...metadata,
            ...(metadata.onboardingSession && {
              onboardingSession: {
                ...existing.metadata?.onboardingSession,
                ...metadata.onboardingSession,
              },
            }),
          },
        };

        persistedTopics[id] = nextTopic;

        return [nextTopic];
      }),
    };
    mockAgentService = {
      getBuiltinAgent: vi.fn(async () => ({ id: 'builtin-agent-1' })),
    };
    mockAgentModel = {
      getBuiltinAgent: vi.fn(async () => ({ id: 'inbox-agent-1' })),
    };
    mockSourceStore = {
      deleteSession: vi.fn(async () => undefined),
    };
    mockUnderstandingRepository = {
      removeForReset: vi.fn(async () => undefined),
    };

    vi.mocked(AgentModel).mockImplementation(function () {
      return mockAgentModel as any;
    });
    vi.mocked(UserModel).mockImplementation(function () {
      return mockUserModel as any;
    });
    vi.mocked(TopicModel).mockImplementation(function () {
      return mockTopicModel as any;
    });
    vi.mocked(AgentService).mockImplementation(function () {
      return mockAgentService as any;
    });
    vi.mocked(UnderstandingSourceStore).mockImplementation(function () {
      return mockSourceStore as any;
    });
    vi.mocked(OnboardingUnderstandingRepository).mockImplementation(function () {
      return mockUnderstandingRepository as any;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** @example Advancing from Learn Your World to Profile preserves generated Understanding. */
  it('keeps Understanding data during normal step navigation', async () => {
    persistedUserState.agentOnboarding = {
      activeTopicId: 'topic-1',
      version: AGENT_ONBOARDING_VERSION,
    };
    persistedUserState.onboarding = {
      currentStep: 3,
      version: CURRENT_ONBOARDING_VERSION,
    };

    const service = new OnboardingService(mockDb, userId);
    await service.updateOnboarding({ currentStep: 4, version: CURRENT_ONBOARDING_VERSION });

    expect(mockUnderstandingRepository.removeForReset).not.toHaveBeenCalled();
    expect(persistedUserState.onboarding).toEqual({
      currentStep: 4,
      version: CURRENT_ONBOARDING_VERSION,
    });
  });

  /** @example Resetting the classic flow to Welcome invalidates generated session data. */
  it('cleans Understanding data when onboarding restarts at the welcome step', async () => {
    persistedUserState.agentOnboarding = {
      activeTopicId: 'topic-1',
      version: AGENT_ONBOARDING_VERSION,
    };
    persistedUserState.onboarding = {
      currentStep: 7,
      version: CURRENT_ONBOARDING_VERSION,
    };
    mockUnderstandingRepository.removeForReset.mockResolvedValue({
      id: 'understanding-session',
      sources: {},
    });

    const service = new OnboardingService(mockDb, userId);

    // ROOT CAUSE:
    //
    // The classic update API previously changed only users.onboarding. The active topic retained a
    // completed Understanding session without task recommendations, so restarting reused that
    // session and had no pending provider capable of triggering recommendation generation.
    //
    // We fixed this by clearing generated topic state before persisting the reset cursor.
    await service.updateOnboarding({ currentStep: 1, version: CURRENT_ONBOARDING_VERSION });

    expect(mockUnderstandingRepository.removeForReset).toHaveBeenCalledWith('topic-1');
    expect(mockSourceStore.deleteSession).toHaveBeenCalledWith({
      sessionId: 'understanding-session',
      userId,
    });
    expect(persistedUserState.onboarding).toEqual({
      currentStep: 1,
      version: CURRENT_ONBOARDING_VERSION,
    });
  });

  /** @example Upgrading the onboarding version invalidates data generated by the previous flow. */
  it('cleans Understanding data when onboarding version changes', async () => {
    persistedUserState.agentOnboarding = {
      activeTopicId: 'topic-1',
      version: AGENT_ONBOARDING_VERSION,
    };
    persistedUserState.onboarding = { currentStep: 1, version: 1 };

    const service = new OnboardingService(mockDb, userId);
    await service.updateOnboarding({ currentStep: 2, version: CURRENT_ONBOARDING_VERSION });

    expect(mockUnderstandingRepository.removeForReset).toHaveBeenCalledWith('topic-1');
    expect(persistedUserState.onboarding).toEqual({
      currentStep: 2,
      version: CURRENT_ONBOARDING_VERSION,
    });
  });

  it('still updates onboarding when Understanding external cleanup fails', async () => {
    persistedUserState.agentOnboarding = {
      activeTopicId: 'topic-1',
      version: CURRENT_ONBOARDING_VERSION,
    };
    mockUnderstandingRepository.removeForReset.mockResolvedValue({
      id: 'understanding-session',
      sources: {},
    });
    mockSourceStore.deleteSession.mockRejectedValue(new Error('redis unavailable'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(function () {
      return undefined;
    });

    const service = new OnboardingService(mockDb, userId);
    await service.updateOnboarding({ currentStep: 1, version: CURRENT_ONBOARDING_VERSION });

    expect(persistedUserState.onboarding).toEqual({
      currentStep: 1,
      version: CURRENT_ONBOARDING_VERSION,
    });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  describe('getOrCreateState', () => {
    it('creates the onboarding topic with its session metadata', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-17T08:00:00.000Z'));

      const service = new OnboardingService(mockDb, userId);
      const result = await service.getOrCreateState();

      expect(result).toEqual({
        agentId: 'builtin-agent-1',
        agentOnboarding: { activeTopicId: 'topic-1', version: CURRENT_ONBOARDING_VERSION },
        topicId: 'topic-1',
      });
      expect(mockTopicModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: 'builtin-agent-1', title: 'Onboarding' }),
      );
      expect(persistedTopics['topic-1']?.metadata?.onboardingSession).toEqual({
        lastActiveAt: '2026-04-17T08:00:00.000Z',
        startedAt: '2026-04-17T08:00:00.000Z',
        version: AGENT_ONBOARDING_VERSION,
      });
      expect(persistedUserState.agentOnboarding).toEqual({
        activeTopicId: 'topic-1',
        version: CURRENT_ONBOARDING_VERSION,
      });
    });

    it('reuses the active topic without rewriting state or session', async () => {
      persistedUserState.agentOnboarding = {
        activeTopicId: 'topic-1',
        version: AGENT_ONBOARDING_VERSION,
      };
      const onboardingSession = {
        lastActiveAt: '2026-04-16T00:00:00.000Z',
        startedAt: '2026-04-16T00:00:00.000Z',
        understanding: { id: 'understanding-session', sources: {} },
        version: AGENT_ONBOARDING_VERSION,
      };
      persistedTopics['topic-1'] = {
        agentId: 'builtin-agent-1',
        id: 'topic-1',
        metadata: { onboardingSession },
      };

      const service = new OnboardingService(mockDb, userId);
      const result = await service.getOrCreateState();

      expect(result.topicId).toBe('topic-1');
      expect(mockTopicModel.create).not.toHaveBeenCalled();
      expect(mockTopicModel.updateMetadata).not.toHaveBeenCalled();
      expect(mockUserModel.updateUser).not.toHaveBeenCalled();
      expect(persistedTopics['topic-1'].metadata.onboardingSession).toEqual(onboardingSession);
    });

    it('adds session metadata to an active topic that lacks it', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-17T08:00:00.000Z'));
      persistedUserState.agentOnboarding = {
        activeTopicId: 'topic-1',
        version: AGENT_ONBOARDING_VERSION,
      };
      persistedTopics['topic-1'] = { agentId: 'builtin-agent-1', id: 'topic-1', metadata: {} };

      const service = new OnboardingService(mockDb, userId);
      await service.getOrCreateState();

      expect(mockTopicModel.create).not.toHaveBeenCalled();
      expect(persistedTopics['topic-1'].metadata.onboardingSession).toEqual({
        lastActiveAt: '2026-04-17T08:00:00.000Z',
        startedAt: '2026-04-17T08:00:00.000Z',
        version: AGENT_ONBOARDING_VERSION,
      });
    });

    it('replaces a stale activeTopicId with a new topic', async () => {
      persistedUserState.agentOnboarding = {
        activeTopicId: 'deleted-topic',
        version: AGENT_ONBOARDING_VERSION,
      };

      const service = new OnboardingService(mockDb, userId);
      const result = await service.getOrCreateState();

      expect(result.topicId).toBe('topic-1');
      expect(persistedUserState.agentOnboarding.activeTopicId).toBe('topic-1');
    });

    it('drops legacy conversational state fields when it saves', async () => {
      persistedUserState.agentOnboarding = {
        discoveryStartUserMessageCount: 3,
        draft: { agentIdentity: { name: 'Jarvis' } },
        version: AGENT_ONBOARDING_VERSION,
      };

      const service = new OnboardingService(mockDb, userId);
      await service.getOrCreateState();

      expect(persistedUserState.agentOnboarding).toEqual({
        activeTopicId: 'topic-1',
        version: AGENT_ONBOARDING_VERSION,
      });
    });
  });

  it('transfers the onboarding topic to the inbox agent when finishing', async () => {
    persistedUserState.agentOnboarding = {
      activeTopicId: 'topic-1',
      version: CURRENT_ONBOARDING_VERSION,
    };
    persistedTopics['topic-1'] = {
      agentId: 'web-onboarding-agent',
      id: 'topic-1',
      metadata: {
        onboardingSession: {
          lastActiveAt: '2026-04-16T00:00:00.000Z',
          startedAt: '2026-04-16T00:00:00.000Z',
          version: CURRENT_ONBOARDING_VERSION,
        },
      },
    };

    const service = new OnboardingService(mockDb as any, userId);
    const result = await service.finishOnboarding();

    expect(result.success).toBe(true);
    expect(result.agentId).toBe('inbox-agent-1');
    expect(result.topicId).toBe('topic-1');
    expect(mockDb.transaction).toHaveBeenCalledTimes(1);
    expect(transactionUpdateCalls).toHaveLength(3);
    expect(persistedTopics['topic-1']?.metadata?.onboardingSession).toEqual({
      finishedAt: result.finishedAt,
      lastActiveAt: result.finishedAt,
      startedAt: '2026-04-16T00:00:00.000Z',
      version: AGENT_ONBOARDING_VERSION,
    });
    expect(persistedUserState.agentOnboarding.finishedAt).toBe(result.finishedAt);
    expect(persistedUserState.onboarding.finishedAt).toBe(result.finishedAt);
  });

  it('does not re-parent children when the topic is trashed after the pre-read', async () => {
    persistedUserState.agentOnboarding = {
      activeTopicId: 'topic-1',
      version: CURRENT_ONBOARDING_VERSION,
    };
    persistedTopics['topic-1'] = {
      agentId: 'web-onboarding-agent',
      id: 'topic-1',
      metadata: {},
    };
    // Simulate the live-row guarded topic update losing a race with trashing.
    transactionTopicUpdateRows = [];

    const service = new OnboardingService(mockDb as any, userId);
    const result = await service.finishOnboarding();

    expect(result.success).toBe(true);
    expect(mockDb.transaction).toHaveBeenCalledTimes(1);
    expect(transactionUpdateCalls).toHaveLength(1);
    expect(transactionUpdateCalls[0].returning).toHaveBeenCalledWith({ id: expect.anything() });
  });

  it('is idempotent when finishOnboarding is called after completion', async () => {
    persistedUserState.agentOnboarding = {
      activeTopicId: 'topic-1',
      finishedAt: '2026-03-24T00:00:00.000Z',
      version: CURRENT_ONBOARDING_VERSION,
    };
    persistedTopics['topic-1'] = { agentId: 'inbox-agent-1', id: 'topic-1', metadata: {} };

    const service = new OnboardingService(mockDb as any, userId);
    const result = await service.finishOnboarding();

    expect(result).toEqual({
      agentId: 'inbox-agent-1',
      content: 'Agent onboarding already completed.',
      finishedAt: '2026-03-24T00:00:00.000Z',
      success: true,
      topicId: 'topic-1',
    });
  });

  it('does not transfer a visitor topic pointed at by activeTopicId', async () => {
    // Regression: if `activeTopicId` ever points at a share-visitor topic
    // (creator's userId but non-null senderId), finishing onboarding must NOT
    // re-parent it into the creator's inbox.
    const visitorTopicId = 'visitor-topic';
    persistedUserState.agentOnboarding = {
      activeTopicId: visitorTopicId,
      version: CURRENT_ONBOARDING_VERSION,
    };
    persistedTopics[visitorTopicId] = {
      agentId: 'shared-agent-1',
      id: visitorTopicId,
      metadata: {},
      senderId: 'visitor-user-1',
    };

    const service = new OnboardingService(mockDb, userId);
    const result = await service.finishOnboarding();

    expect(result.success).toBe(true);
    // The transfer transaction must not have fired for the visitor topic.
    expect(mockDb.transaction).not.toHaveBeenCalled();
    expect(transactionUpdateCalls).toHaveLength(0);
    // Topic is untouched — agentId still the visitor-facing shared agent.
    expect(persistedTopics[visitorTopicId]?.agentId).toBe('shared-agent-1');
  });
});
