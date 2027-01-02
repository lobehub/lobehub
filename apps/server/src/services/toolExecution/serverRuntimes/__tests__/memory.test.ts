import type { LobeChatDatabase } from '@lobechat/database';
import { LayersEnum, MergeStrategyEnum } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ToolExecutionContext } from '../../types';

const mocks = vi.hoisted(() => ({
  createFtsSearchRepo: vi.fn(async () => ({ ftsSearchCandidateEnabled: false })),
  embeddings: vi.fn(),
  initModelRuntimeFromDB: vi.fn(),
  initModelRuntimeWithUserPayload: vi.fn(),
  normalizeUserMemorySearchQueries: vi.fn(function (queries?: string[]) {
    return queries ?? [];
  }),
  queryMemories: vi.fn(),
  recordUserMemoryLexicalSearchDecision: vi.fn(),
  searchMemory: vi.fn(),
  shouldRunUserMemoryLexicalSearch: vi.fn(),
  updateIdentityEntry: vi.fn(),
}));

vi.mock('@/database/models/userMemory', () => ({
  normalizeUserMemorySearchQueries: mocks.normalizeUserMemorySearchQueries,
  shouldRunUserMemoryLexicalSearch: mocks.shouldRunUserMemoryLexicalSearch,
  UserMemoryModel: vi.fn().mockImplementation(function () {
    return {
      queryMemories: mocks.queryMemories,
      searchMemory: mocks.searchMemory,
      updateIdentityEntry: mocks.updateIdentityEntry,
    };
  }),
}));

vi.mock('@/database/schemas', () => ({
  userSettings: { id: 'id' },
}));

vi.mock('@/server/globalConfig', () => ({
  getServerDefaultFilesConfig: vi.fn(function () {
    return {
      embeddingModel: { model: 'default-embedding-model', provider: 'default-provider' },
    };
  }),
}));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: mocks.initModelRuntimeFromDB,
  initModelRuntimeWithUserPayload: mocks.initModelRuntimeWithUserPayload,
}));

vi.mock('@/server/services/agentSignal/procedure', () => ({
  emitToolOutcomeSafely: vi.fn(),
  resolveToolOutcomeScope: vi.fn(function () {
    return { scope: 'user', scopeKey: 'user-1' };
  }),
}));

vi.mock('@/server/services/agentSignal/store/adapters/redis/policyStateStore', () => ({
  redisPolicyStateStore: {},
}));

vi.mock('@/server/services/ftsSearch', () => ({
  createFtsSearchRepo: mocks.createFtsSearchRepo,
}));

vi.mock('@/server/services/ftsSearch/observability', () => ({
  recordUserMemoryLexicalSearchDecision: mocks.recordUserMemoryLexicalSearchDecision,
}));

const { memoryRuntime } = await import('../memory');

const createContext = (): ToolExecutionContext => ({
  memoryEmbeddingRuntime: {
    model: 'server-embedding-model',
    payload: {
      apiKey: 'server-key',
      baseURL: 'https://embedding.example.com/v1',
    },
    provider: 'server-provider',
  },
  serverDB: {
    query: {
      userSettings: {
        findFirst: vi.fn(async () => undefined),
      },
    },
  } as unknown as LobeChatDatabase,
  toolManifestMap: {},
  userId: 'synthetic-user',
});

describe('memoryRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects visitor-funded runs before accessing any account memory or embedding settings', async () => {
    const context = createContext();
    await expect(
      memoryRuntime.factory({
        ...context,
        agentShareVisitor: {
          agentId: 'agent',
          shareId: 'share',
          visitorUserId: 'visitor',
          visitorScope: { provider: 'lobehub', workspaceId: null },
        },
      }),
    ).rejects.toThrow(/unavailable/);
    expect(context.serverDB!.query.userSettings.findFirst).not.toHaveBeenCalled();
    expect(mocks.createFtsSearchRepo).not.toHaveBeenCalled();
  });

  it('uses server-owned embedding runtime for memory search', async () => {
    mocks.embeddings.mockResolvedValueOnce([[0.1, 0.2, 0.3]]);
    mocks.initModelRuntimeWithUserPayload.mockReturnValueOnce({
      embeddings: mocks.embeddings,
    });
    mocks.searchMemory.mockResolvedValueOnce({
      activities: [],
      contexts: [],
      identities: [],
      preferences: [],
    });

    const runtime = await memoryRuntime.factory(createContext());

    await runtime.searchUserMemory({ queries: ['renewal timeline'] });

    expect(mocks.initModelRuntimeWithUserPayload).toHaveBeenCalledWith(
      'server-provider',
      {
        apiKey: 'server-key',
        baseURL: 'https://embedding.example.com/v1',
      },
      { userId: 'synthetic-user' },
    );
    expect(mocks.initModelRuntimeFromDB).not.toHaveBeenCalled();
    expect(mocks.embeddings).toHaveBeenCalledWith(
      expect.objectContaining({
        input: ['renewal timeline'],
        model: 'server-embedding-model',
      }),
      expect.objectContaining({ user: 'synthetic-user' }),
    );
    expect(mocks.searchMemory).toHaveBeenCalledWith(
      expect.objectContaining({ queries: ['renewal timeline'] }),
      [[0.1, 0.2, 0.3]],
    );
  });

  describe('context layer limits (default medium effort)', () => {
    const emptyResult = {
      activities: [],
      contexts: [],
      identities: [],
      preferences: [],
    };

    const runSearch = async (params: Record<string, unknown>) => {
      mocks.embeddings.mockResolvedValueOnce([[0.1, 0.2, 0.3]]);
      mocks.initModelRuntimeWithUserPayload.mockReturnValueOnce({ embeddings: mocks.embeddings });
      mocks.searchMemory.mockResolvedValueOnce(emptyResult);

      const runtime = await memoryRuntime.factory(createContext());
      await runtime.searchUserMemory({ queries: ['Project Atlas launch'], ...params });

      return mocks.searchMemory.mock.calls[0][0].topK;
    };

    it('searches context memories when the agent asks for the context layer', async () => {
      const topK = await runSearch({ layers: ['context'] });

      expect(topK.contexts).toBeGreaterThan(0);
    });

    it('honours an explicit topK.contexts within the explicit-request cap', async () => {
      const topK = await runSearch({ topK: { contexts: 10 } });

      expect(topK).toMatchObject({ contexts: 2 });
    });

    it('keeps context memories out of searches that do not ask for them', async () => {
      const topK = await runSearch({ layers: ['preference'] });

      expect(topK).toMatchObject({ activities: 3, contexts: 0, preferences: 3 });
    });
  });

  it('records the lexical decision on the default Gateway memory path', async () => {
    const longQuery = 'context '.repeat(40).trimEnd();
    const embedding = [0.1, 0.2, 0.3];
    mocks.embeddings.mockResolvedValueOnce([embedding]);
    mocks.initModelRuntimeWithUserPayload.mockReturnValueOnce({ embeddings: mocks.embeddings });
    mocks.searchMemory.mockResolvedValueOnce({
      activities: [],
      contexts: [],
      identities: [],
      preferences: [],
    });
    mocks.shouldRunUserMemoryLexicalSearch.mockReturnValueOnce(false);

    const runtime = await memoryRuntime.factory(createContext());

    await runtime.searchUserMemory({ queries: [longQuery] });

    expect(mocks.shouldRunUserMemoryLexicalSearch).toHaveBeenCalledWith([longQuery], [embedding]);
    expect(mocks.recordUserMemoryLexicalSearchDecision).toHaveBeenCalledWith({
      decision: 'skipped_long_context',
      queryCharacters: Array.from(longQuery).length,
      source: 'tool',
    });
  });

  // A tool call sends only the fields it changes; replace must not clear the rest.
  it('updates only the identity fields the tool call sent, keeping the rest on replace', async () => {
    mocks.embeddings.mockResolvedValueOnce([[0.1, 0.2, 0.3]]);
    mocks.initModelRuntimeWithUserPayload.mockReturnValueOnce({
      embeddings: mocks.embeddings,
    });
    mocks.updateIdentityEntry.mockResolvedValueOnce(true);

    const runtime = await memoryRuntime.factory(createContext());

    const result = await runtime.updateIdentityMemory({
      id: 'mem_1',
      mergeStrategy: MergeStrategyEnum.Replace,
      set: { title: null, withIdentity: { description: null, role: 'lead maintainer' } },
    });

    expect(result.success).toBe(true);
    expect(mocks.updateIdentityEntry).toHaveBeenCalledWith({
      base: undefined,
      identity: { role: 'lead maintainer' },
      identityId: 'mem_1',
      mergeStrategy: 'replace',
      preserveOmittedFields: true,
    });
  });

  // Regression: a thrown non-Error used to read "Failed to update identity memory: undefined".
  it('reports a thrown non-Error value instead of undefined', async () => {
    mocks.embeddings.mockResolvedValueOnce([[0.1, 0.2, 0.3]]);
    // The identity write embeds through the DB runtime, not the user-payload one.
    mocks.initModelRuntimeFromDB.mockResolvedValueOnce({ embeddings: mocks.embeddings });
    mocks.updateIdentityEntry.mockRejectedValueOnce({ code: 400, status: 'invalid_request' });

    const runtime = await memoryRuntime.factory(createContext());

    const result = await runtime.updateIdentityMemory({
      id: 'mem_1',
      mergeStrategy: MergeStrategyEnum.Replace,
      set: { withIdentity: { description: 'x' } },
    });

    expect(result.success).toBe(false);
    // The tool runtime reports the failure as `content`, mirroring what the model would see.
    // Regression: the detail rendered as `undefined`, so the thrown payload never reached the model.
    expect(result.content).toContain('{"code":400,"status":"invalid_request"}');
    expect(result.content).not.toMatch(/: undefined$/);
  });

  it('lists paginated memories through queryMemories and maps layer ids', async () => {
    mocks.queryMemories.mockResolvedValueOnce({
      items: [
        {
          context: {
            capturedAt: new Date('2026-05-01T00:00:00.000Z'),
            createdAt: new Date('2026-05-01T00:00:00.000Z'),
            currentStatus: 'completed',
            description: 'Old migration done.',
            id: 'ctx_99',
            scoreImpact: 0.7,
            scoreUrgency: 0.2,
            tags: ['infra'],
            title: 'Old migration',
            type: 'project',
          },
          layer: LayersEnum.Context,
          memory: {
            createdAt: new Date('2026-05-01T00:00:00.000Z'),
            id: 'mem_parent_99',
            memoryCategory: 'work',
            memoryType: 'context',
            tags: ['infra'],
            title: 'Old migration',
          },
        },
      ],
      page: 1,
      pageSize: 1,
      total: 3,
    });

    const runtime = await memoryRuntime.factory(createContext());
    const result = await runtime.listUserMemories({
      layer: LayersEnum.Context,
      order: 'asc',
      page: 1,
      pageSize: 1,
    });

    expect(mocks.queryMemories).toHaveBeenCalledWith(
      expect.objectContaining({
        layer: LayersEnum.Context,
        order: 'asc',
        page: 1,
        pageSize: 1,
      }),
    );
    expect(result.success).toBe(true);
    expect(result.state).toMatchObject({
      hasMore: true,
      items: [
        expect.objectContaining({
          content: 'Old migration done.',
          id: 'ctx_99',
          status: 'completed',
          title: 'Old migration',
        }),
      ],
      layer: LayersEnum.Context,
      page: 1,
      pageSize: 1,
      total: 3,
    });
    expect(result.content).toContain('id="ctx_99"');
    expect(result.content).not.toContain('mem_parent_99');
  });
});
