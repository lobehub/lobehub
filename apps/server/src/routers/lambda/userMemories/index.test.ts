// @vitest-environment node
import { LayersEnum, TypesEnum } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerDB } from '@/database/core/db-adaptor';
import type * as UserMemoryModule from '@/database/models/userMemory';
import { UserMemoryModel } from '@/database/models/userMemory';
import { FtsSearchCandidateError } from '@/database/repositories/ftsSearch';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import { userMemoriesRouter } from '.';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(),
}));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

vi.mock('@/database/models/userMemory', async (importOriginal) => {
  const actual = await importOriginal<typeof UserMemoryModule>();
  const mockUserMemoryModel: any = vi.fn();
  mockUserMemoryModel.parseDateFromString = actual.UserMemoryModel.parseDateFromString;
  mockUserMemoryModel.parseAssociatedLocations = actual.UserMemoryModel.parseAssociatedLocations;
  mockUserMemoryModel.parseAssociatedObjects = actual.UserMemoryModel.parseAssociatedObjects;
  mockUserMemoryModel.parseAssociatedSubjects = actual.UserMemoryModel.parseAssociatedSubjects;
  return {
    ...actual,
    UserMemoryModel: mockUserMemoryModel,
  } satisfies typeof UserMemoryModule;
});

const embeddingsMock = vi.fn();
const mockCtx = { userId: 'test-user' };
const makeServerDBMock = (query: Record<string, any> = {}) => ({
  query: {
    userSettings: {
      findFirst: vi.fn().mockResolvedValue({ memory: null }),
    },
    ...query,
  },
});

beforeEach(() => {
  vi.clearAllMocks();

  embeddingsMock.mockImplementation(async ({ input }: { input: string[] | string }) => {
    const items = Array.isArray(input) ? input : [input];
    return items.map((_, index) => [index + 1]);
  });

  vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
    embeddings: embeddingsMock,
  } as any);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('memoryRouter.reEmbedMemories', () => {
  it('re-embeds memories across tables and returns aggregate stats', async () => {
    const updateUserMemoryVectors = vi.fn().mockResolvedValue(undefined);
    const updateContextVectors = vi.fn().mockResolvedValue(undefined);
    const updatePreferenceVectors = vi.fn().mockResolvedValue(undefined);
    const updateIdentityVectors = vi.fn().mockResolvedValue(undefined);
    const updateExperienceVectors = vi.fn().mockResolvedValue(undefined);
    const updateActivityVectors = vi.fn().mockResolvedValue(undefined);

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        updateContextVectors,
        updateExperienceVectors,
        updateIdentityVectors,
        updateActivityVectors,
        updatePreferenceVectors,
        updateUserMemoryVectors,
      } as any;
    });

    const userMemoriesRows = [{ id: 'memory-1', details: 'detail text', summary: 'summary text' }];
    const contextsRows = [{ id: 'context-1', description: 'context text' }];
    const preferencesRows = [{ id: 'preference-1', conclusionDirectives: 'directive text' }];
    const identitiesRows = [{ id: 'identity-1', description: 'identity text' }];
    const experiencesRows = [
      {
        action: 'action text',
        id: 'experience-1',
        keyLearning: 'learning text',
        situation: 'situation text',
      },
    ];
    const activitiesRows = [
      { feedback: 'feedback text', id: 'activity-1', narrative: 'narrative text' },
    ];

    const dbStub = makeServerDBMock({
      userMemories: {
        findMany: vi.fn().mockResolvedValue(userMemoriesRows),
      },
      userMemoriesContexts: {
        findMany: vi.fn().mockResolvedValue(contextsRows),
      },
      userMemoriesExperiences: {
        findMany: vi.fn().mockResolvedValue(experiencesRows),
      },
      userMemoriesIdentities: {
        findMany: vi.fn().mockResolvedValue(identitiesRows),
      },
      userMemoriesPreferences: {
        findMany: vi.fn().mockResolvedValue(preferencesRows),
      },
      userMemoriesActivities: {
        findMany: vi.fn().mockResolvedValue(activitiesRows),
      },
    });

    vi.mocked(getServerDB).mockResolvedValue(dbStub as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    const result = await caller.reEmbedMemories();

    expect(result.success).toBe(true);
    expect(result.aggregate).toEqual({ failed: 0, skipped: 0, succeeded: 6, total: 6 });
    expect(result.results?.userMemories).toEqual({ failed: 0, skipped: 0, succeeded: 1, total: 1 });
    expect(result.results?.contexts).toEqual({ failed: 0, skipped: 0, succeeded: 1, total: 1 });
    expect(result.results?.preferences).toEqual({ failed: 0, skipped: 0, succeeded: 1, total: 1 });
    expect(result.results?.identities).toEqual({ failed: 0, skipped: 0, succeeded: 1, total: 1 });
    expect(result.results?.experiences).toEqual({ failed: 0, skipped: 0, succeeded: 1, total: 1 });
    expect(result.results?.activities).toEqual({ failed: 0, skipped: 0, succeeded: 1, total: 1 });

    expect(updateUserMemoryVectors).toHaveBeenCalledWith('memory-1', {
      detailsVector1024: [2],
      summaryVector1024: [1],
    });
    expect(updateContextVectors).toHaveBeenCalledWith('context-1', {
      descriptionVector: [1],
    });
    expect(updatePreferenceVectors).toHaveBeenCalledWith('preference-1', {
      conclusionDirectivesVector: [1],
    });
    expect(updateIdentityVectors).toHaveBeenCalledWith('identity-1', {
      descriptionVector: [1],
    });
    expect(updateExperienceVectors).toHaveBeenCalledWith('experience-1', {
      actionVector: [2],
      keyLearningVector: [3],
      situationVector: [1],
    });
    expect(updateActivityVectors).toHaveBeenCalledWith('activity-1', {
      feedbackVector: [2],
      narrativeVector: [1],
    });

    expect(embeddingsMock).toHaveBeenCalledTimes(6);

    for (const call of embeddingsMock.mock.calls) {
      expect(call[1]).toEqual(expect.objectContaining({ user: 'test-user' }));
    }
  });
});

describe('userMemories.queryMemories', () => {
  it('forwards filters and pagination to the model and returns the result', async () => {
    const queryMemories = vi.fn().mockResolvedValue({
      items: [{ id: 'mem-1' }],
      page: 2,
      pageSize: 5,
      total: 1,
    });

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        queryMemories,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    const input = {
      categories: ['work'],
      layer: 'context',
      order: 'asc' as const,
      page: 2,
      pageSize: 5,
      q: 'atlas',
      sort: 'scoreImpact' as const,
      tags: ['project'],
      types: ['topic'],
    };

    const result = await caller.queryMemories(input as any);

    expect(queryMemories).toHaveBeenCalledWith({
      ...input,
      order: 'asc',
      sort: 'scoreImpact',
    });
    expect(result).toEqual({
      items: [{ id: 'mem-1' }],
      page: 2,
      pageSize: 5,
      total: 1,
    });
  });

  it('applies default sort and order when not provided', async () => {
    const queryMemories = vi.fn().mockResolvedValue({
      items: [],
      page: 1,
      pageSize: 20,
      total: 0,
    });

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        queryMemories,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    await caller.queryMemories();

    expect(queryMemories).toHaveBeenCalledWith({
      order: 'desc',
    });
  });

  it('propagates candidate-provider failures instead of returning a successful empty page', async () => {
    const providerError = new Error('Elasticsearch unavailable');
    const queryMemories = vi.fn().mockRejectedValue(new FtsSearchCandidateError(providerError));

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return { queryMemories } as any;
    });
    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    await expect(caller.queryMemories({ q: 'atlas' })).rejects.toMatchObject({
      cause: {
        cause: providerError,
        name: FtsSearchCandidateError.name,
      },
      code: 'INTERNAL_SERVER_ERROR',
    });
  });
});

describe('userMemories.getMemoryDetail', () => {
  it('forwards memory id to model and returns detail', async () => {
    const getMemoryDetail = vi.fn().mockResolvedValue({ id: 'mem-1', layer: 'experience' });

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        getMemoryDetail,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    const result = await caller.getMemoryDetail({
      id: 'mem-1',
      layer: LayersEnum.Experience,
    } as any);

    expect(getMemoryDetail).toHaveBeenCalledWith({
      id: 'mem-1',
      layer: LayersEnum.Experience,
    });
    expect(result).toEqual({ id: 'mem-1', layer: 'experience' });
  });

  it('returns null when model throws', async () => {
    const getMemoryDetail = vi.fn().mockRejectedValue(new Error('boom'));

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        getMemoryDetail,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    const result = await caller.getMemoryDetail({
      id: 'mem-1',
      layer: LayersEnum.Experience,
    } as any);

    expect(result).toBeNull();
  });
});

describe('userMemories.retrieveMemory', () => {
  it('returns aggregated memory search results', async () => {
    const searchMemory = vi.fn().mockResolvedValue({
      activities: [],
      contexts: [
        {
          accessedAt: new Date('2024-01-01T00:00:00.000Z'),
          associatedObjects: [{ name: 'Roadmap' }],
          associatedSubjects: [{ name: 'Atlas Team' }],
          createdAt: new Date('2024-01-01T00:00:00.000Z'),
          currentStatus: 'active',
          description: 'Coordinating weekly syncs for Project Atlas',
          id: 'ctx-1',
          metadata: { priority: 'high' },
          scoreImpact: 0.9,
          scoreUrgency: 0.6,
          tags: ['project', 'atlas'],
          title: 'Project Atlas coordination',
          type: 'project',
          updatedAt: new Date('2024-01-02T00:00:00.000Z'),
          userMemoryIds: ['mem-1'],
        },
      ],
      experiences: [
        {
          accessedAt: new Date('2024-01-03T00:00:00.000Z'),
          action: 'Facilitated sprint planning',
          createdAt: new Date('2024-01-02T00:00:00.000Z'),
          id: 'exp-1',
          keyLearning: 'Team wants clearer milestones',
          metadata: { feedback: 'positive' },
          possibleOutcome: 'Improved roadmap transparency',
          reasoning: 'Helps unblock design team',
          scoreConfidence: 0.8,
          situation: 'Sprint 5 planning',
          tags: ['planning'],
          type: 'meeting',
          updatedAt: new Date('2024-01-02T12:00:00.000Z'),
          userMemoryId: 'mem-2',
        },
      ],
      identities: [],
      meta: {
        appliedFilters: { queries: ['Project Atlas'] },
        appliedQueries: ['Project Atlas'],
        layers: {
          activities: { hasMore: false, returned: 0, total: 0 },
          contexts: { hasMore: false, returned: 1, total: 1 },
          experiences: { hasMore: false, returned: 1, total: 1 },
          identities: { hasMore: false, returned: 0, total: 0 },
          preferences: { hasMore: false, returned: 1, total: 1 },
        },
      },
      preferences: [
        {
          accessedAt: new Date('2024-01-03T00:00:00.000Z'),
          conclusionDirectives: 'Always provide concise weekly status updates for Project Atlas',
          createdAt: new Date('2024-01-02T00:00:00.000Z'),
          id: 'pref-1',
          metadata: { channel: 'email' },
          scorePriority: 0.7,
          suggestions: ['Prepare summary every Friday'],
          tags: ['communication'],
          type: 'workflow',
          updatedAt: new Date('2024-01-02T12:00:00.000Z'),
          userMemoryId: 'mem-3',
        },
      ],
    });

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        searchMemory,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    const result = await caller.searchMemory({
      queries: ['Project Atlas'],
      topK: { activities: 1, contexts: 1, experiences: 1, identities: 1, preferences: 1 },
    });

    expect(embeddingsMock).toHaveBeenCalledTimes(1);
    expect(embeddingsMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ user: 'test-user' }),
    );
    expect(searchMemory.mock.calls[0][0]).toStrictEqual({
      queries: ['Project Atlas'],
      // An explicit topK.contexts opts in to context memories even at medium
      // effort; experience memory stays retired.
      topK: { activities: 1, contexts: 1, experiences: 0, identities: 1, preferences: 1 },
    });
    expect(searchMemory.mock.calls[0][1]).toStrictEqual([[1]]);

    expect(result.contexts[0]).toMatchObject({
      id: 'ctx-1',
      title: 'Project Atlas coordination',
      currentStatus: 'active',
    });
    expect(result.experiences[0]).toMatchObject({
      id: 'exp-1',
      situation: 'Sprint 5 planning',
    });
    expect(result.preferences[0]).toMatchObject({
      id: 'pref-1',
      conclusionDirectives: 'Always provide concise weekly status updates for Project Atlas',
    });
  });

  // #15695: search used to read only DEFAULT_FILES_CONFIG, so a memory embedding model set for
  // extraction never reached the query side and search fell back to OpenAI.
  it('embeds the query with the memory embedding model extraction uses', async () => {
    const previous = {
      model: process.env.MEMORY_USER_MEMORY_EMBEDDING_MODEL,
      provider: process.env.MEMORY_USER_MEMORY_EMBEDDING_PROVIDER,
    };
    process.env.MEMORY_USER_MEMORY_EMBEDDING_PROVIDER = 'ollama';
    process.env.MEMORY_USER_MEMORY_EMBEDDING_MODEL = 'nomic-embed-text-v2-moe:latest';

    try {
      const searchMemory = vi.fn().mockResolvedValue({
        activities: [],
        contexts: [],
        experiences: [],
        identities: [],
        meta: { appliedFilters: {}, appliedQueries: [], layers: {} },
        preferences: [],
      });
      vi.mocked(UserMemoryModel).mockImplementation(function () {
        return { searchMemory } as any;
      });
      const serverDB = makeServerDBMock();
      vi.mocked(getServerDB).mockResolvedValue(serverDB as any);

      await userMemoriesRouter.createCaller(mockCtx as any).searchMemory({ queries: ['tea'] });

      expect(initModelRuntimeFromDB).toHaveBeenCalledWith(serverDB, 'test-user', 'ollama');
      expect(embeddingsMock).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'nomic-embed-text-v2-moe:latest' }),
        expect.anything(),
      );
    } finally {
      for (const [key, value] of [
        ['MEMORY_USER_MEMORY_EMBEDDING_MODEL', previous.model],
        ['MEMORY_USER_MEMORY_EMBEDDING_PROVIDER', previous.provider],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('coerces singleton string filters into arrays before searching', async () => {
    const searchMemory = vi.fn().mockResolvedValue({
      activities: [],
      contexts: [],
      experiences: [],
      identities: [],
      meta: {
        appliedFilters: { layers: ['preference'], queries: ['meal preference tomato eggs tofu'] },
        appliedQueries: ['meal preference tomato eggs tofu'],
        layers: {
          activities: { hasMore: false, returned: 0, total: 0 },
          contexts: { hasMore: false, returned: 0, total: 0 },
          experiences: { hasMore: false, returned: 0, total: 0 },
          identities: { hasMore: false, returned: 0, total: 0 },
          preferences: { hasMore: false, returned: 0, total: 0 },
        },
      },
      preferences: [],
    });

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        searchMemory,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    await caller.searchMemory({
      layers: 'preference' as any,
      queries: 'meal preference tomato eggs tofu' as any,
      topK: { preferences: 10 },
    });

    expect(searchMemory).toHaveBeenCalledWith(
      {
        layers: ['preference'],
        queries: ['meal preference tomato eggs tofu'],
        topK: {
          activities: 3,
          contexts: 0,
          experiences: 0,
          identities: 2,
          preferences: 3,
        },
      },
      [[1]],
    );
  });

  it('normalizes timeIntent month selectors into timeRange before querying', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-27T12:00:00.000Z'));

    const searchMemory = vi.fn().mockResolvedValue({
      activities: [],
      contexts: [],
      experiences: [],
      identities: [],
      meta: {
        appliedFilters: {
          queries: ['Electron ONNX Runtime debugging'],
          timeRange: {
            end: new Date('2025-12-31T23:59:59.999Z'),
            field: 'createdAt',
            start: new Date('2025-12-01T00:00:00.000Z'),
          },
        },
        appliedQueries: ['Electron ONNX Runtime debugging'],
        layers: {
          activities: { hasMore: false, returned: 0, total: 0 },
          contexts: { hasMore: false, returned: 0, total: 0 },
          experiences: { hasMore: false, returned: 0, total: 0 },
          identities: { hasMore: false, returned: 0, total: 0 },
          preferences: { hasMore: false, returned: 0, total: 0 },
        },
      },
      preferences: [],
    });

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        searchMemory,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    await caller.searchMemory({
      queries: ['Electron ONNX Runtime debugging'],
      timeIntent: { month: 12, selector: 'month', year: 2025 },
      topK: { activities: 5, contexts: 5, experiences: 5, identities: 3 },
    });

    expect(searchMemory).toHaveBeenCalledWith(
      {
        queries: ['Electron ONNX Runtime debugging'],
        timeIntent: undefined,
        timeRange: {
          end: new Date('2025-12-31T23:59:59.999Z'),
          field: 'createdAt',
          start: new Date('2025-12-01T00:00:00.000Z'),
        },
        topK: {
          activities: 3,
          contexts: 2,
          experiences: 0,
          identities: 2,
          preferences: 3,
        },
      },
      [[1]],
    );
  });

  it('ignores any client-provided timeIntent field and always uses createdAt', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-27T12:00:00.000Z'));

    const searchMemory = vi.fn().mockResolvedValue({
      activities: [],
      contexts: [],
      experiences: [],
      identities: [],
      meta: {
        appliedFilters: {
          queries: ['activities'],
          timeRange: {
            end: new Date('2026-01-31T23:59:59.999Z'),
            field: 'createdAt',
            start: new Date('2026-01-01T00:00:00.000Z'),
          },
        },
        appliedQueries: ['activities'],
        layers: {
          activities: { hasMore: false, returned: 0, total: 0 },
          contexts: { hasMore: false, returned: 0, total: 0 },
          experiences: { hasMore: false, returned: 0, total: 0 },
          identities: { hasMore: false, returned: 0, total: 0 },
          preferences: { hasMore: false, returned: 0, total: 0 },
        },
      },
      preferences: [],
    });

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        searchMemory,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    await caller.searchMemory({
      queries: ['activities'],
      timeIntent: { field: 'startsAt', month: 1, selector: 'month', year: 2026 } as any,
      topK: { activities: 10 },
    });

    expect(searchMemory).toHaveBeenCalledWith(
      {
        queries: ['activities'],
        timeIntent: undefined,
        timeRange: {
          end: new Date('2026-01-31T23:59:59.999Z'),
          field: 'createdAt',
          start: new Date('2026-01-01T00:00:00.000Z'),
        },
        topK: {
          activities: 3,
          contexts: 0,
          experiences: 0,
          identities: 2,
          preferences: 3,
        },
      },
      [[1]],
    );
  });
});

describe('userMemories.toolAddActivityMemory', () => {
  it('creates activity memory with embeddings and normalized fields', async () => {
    const createActivityMemory = vi.fn().mockResolvedValue({
      activity: { id: 'activity-1' },
      memory: { id: 'memory-1' },
    });

    vi.mocked(UserMemoryModel).mockImplementation(function () {
      return {
        createActivityMemory,
      } as any;
    });

    vi.mocked(getServerDB).mockResolvedValue(makeServerDBMock() as any);

    const caller = userMemoriesRouter.createCaller(mockCtx as any);

    const input = {
      details: 'Discussed roadmap',
      memoryCategory: 'work',
      memoryType: TypesEnum.Activity,
      summary: 'Roadmap sync with Alice',
      tags: ['meeting'],
      title: 'Roadmap sync',
      withActivity: {
        associatedLocations: [{ name: 'HQ', type: 'place' }],
        associatedObjects: [{ name: 'Slides', type: 'item' }],
        associatedSubjects: [{ name: 'Alice', type: 'person' }],
        endsAt: '2024-05-01T11:00:00Z',
        feedback: 'Productive',
        metadata: { source: 'chat' },
        narrative: 'We reviewed milestones and risks',
        notes: 'Follow up with action items',
        startsAt: '2024-05-01T10:00:00Z',
        status: 'completed',
        tags: ['product'],
        timezone: 'UTC',
        type: 'meeting',
      },
    };

    const result = await caller.toolAddActivityMemory(input as any);

    expect(createActivityMemory).toHaveBeenCalledTimes(1);
    expect(createActivityMemory).toHaveBeenCalledWith(
      expect.objectContaining({
        activity: expect.objectContaining({
          associatedLocations: [{ name: 'HQ', type: 'place' }],
          associatedObjects: [{ name: 'Slides' }],
          associatedSubjects: [{ name: 'Alice' }],
          endsAt: new Date('2024-05-01T11:00:00Z'),
          feedback: 'Productive',
          metadata: { source: 'chat' },
          narrative: 'We reviewed milestones and risks',
          notes: 'Follow up with action items',
          startsAt: new Date('2024-05-01T10:00:00Z'),
          status: 'completed',
          tags: ['product'],
          timezone: 'UTC',
          type: 'meeting',
        }),
        memoryLayer: LayersEnum.Activity,
        memoryType: TypesEnum.Activity,
        summaryEmbedding: [1],
      }),
    );

    expect(result).toEqual({
      activityId: 'activity-1',
      memoryId: 'memory-1',
      message: 'Memory saved successfully',
      success: true,
    });
    expect(embeddingsMock).toHaveBeenCalledTimes(4);

    for (const call of embeddingsMock.mock.calls) {
      expect(call[1]).toEqual(expect.objectContaining({ user: 'test-user' }));
    }
  });
});
