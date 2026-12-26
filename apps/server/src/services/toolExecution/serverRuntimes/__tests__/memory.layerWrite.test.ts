import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  embedUserMemoryTexts: vi.fn(),
  initModelRuntimeFromDB: vi.fn(async () => ({})),
}));

vi.mock('@/database/models/userMemory', () => {
  class UserMemoryModel {
    static parseAssociatedLocations = (value: unknown) => value;
    static parseAssociatedObjects = (value: unknown) => value;
    static parseAssociatedSubjects = (value: unknown) => value;
  }
  return {
    normalizeUserMemorySearchQueries: vi.fn(),
    shouldRunUserMemoryLexicalSearch: vi.fn(),
    UserMemoryModel,
  };
});

vi.mock('@/database/schemas', () => ({ userSettings: { id: 'id' } }));

vi.mock('@/server/globalConfig', () => ({
  getServerDefaultFilesConfig: vi.fn(() => ({
    embeddingModel: { model: 'embedding-model', provider: 'embedding-provider' },
  })),
}));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: mocks.initModelRuntimeFromDB,
  initModelRuntimeWithUserPayload: vi.fn(),
}));

vi.mock('@/server/services/memory/userMemory/embedding', () => ({
  embedUserMemoryTexts: mocks.embedUserMemoryTexts,
}));

vi.mock('@/server/services/agentSignal/procedure', () => ({
  emitToolOutcomeSafely: vi.fn(),
  resolveToolOutcomeScope: vi.fn(() => ({ scope: 'user', scopeKey: 'user-1' })),
}));

vi.mock('@/server/services/agentSignal/store/adapters/redis/policyStateStore', () => ({
  redisPolicyStateStore: {},
}));

vi.mock('@/server/services/ftsSearch', () => ({ createFtsSearchRepo: vi.fn() }));

vi.mock('@/server/services/ftsSearch/observability', () => ({
  recordUserMemoryLexicalSearchDecision: vi.fn(),
}));

const { MemoryServerRuntimeService } = await import('../memory');

const createModel = () => ({
  removeActivityEntry: vi.fn(async () => true),
  removeContextEntry: vi.fn(async () => true),
  removePreferenceEntry: vi.fn(async () => true),
  updateActivityEntry: vi.fn(async () => true),
  updateContextEntry: vi.fn(async () => true),
  updatePreferenceEntry: vi.fn(async () => true),
});

const createService = (model = createModel()) => {
  const emitOutcome = vi.fn();
  const service = new MemoryServerRuntimeService({
    emitOutcome,
    memoryEffort: 'medium',
    memoryModel: model as any,
    serverDB: {} as LobeChatDatabase,
    userId: 'user-1',
  });

  return { emitOutcome, model, service };
};

/** Embeds each text as a one-number vector of its length, so tests can tell texts apart. */
const embedByLength = () =>
  mocks.embedUserMemoryTexts.mockImplementation(async ({ input }: { input: string[] }) =>
    input.map((text) => [text.length]),
  );

describe('MemoryServerRuntimeService layer update/remove', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    embedByLength();
  });

  it('updates a context with only the sent fields and re-embeds the changed texts', async () => {
    const { emitOutcome, model, service } = createService();

    const result = await service.updateContextMemory({
      id: 'ctx-1',
      set: {
        summary: 'four',
        tags: ['memory'],
        withContext: { currentStatus: 'completed' as any, description: 'twelve chars' },
      },
    });

    expect(result).toEqual({
      contextId: 'ctx-1',
      message: 'Context memory updated successfully',
      success: true,
    });
    expect(model.updateContextEntry).toHaveBeenCalledWith({
      base: { summary: 'four', summaryVector1024: [4], tags: ['memory'] },
      context: {
        currentStatus: 'completed',
        description: 'twelve chars',
        descriptionVector: [12],
        tags: ['memory'],
      },
      contextId: 'ctx-1',
    });
    expect(mocks.embedUserMemoryTexts).toHaveBeenCalledTimes(2);
    expect(emitOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        apiName: 'updateContextMemory',
        relatedObjects: [{ objectId: 'ctx-1', objectType: 'memory', relation: 'updated' }],
        status: 'succeeded',
        toolAction: 'update',
      }),
    );
  });

  it('maps preference fields to both rows like addPreferenceMemory does', async () => {
    const { model, service } = createService();

    await service.updatePreferenceMemory({
      id: 'pref-1',
      set: {
        memoryType: 'preference' as any,
        withPreference: {
          conclusionDirectives: 'abc',
          extractedScopes: ['chat'],
          suggestions: ['one', 'two'],
        },
      },
    });

    expect(model.updatePreferenceEntry).toHaveBeenCalledWith({
      base: { memoryType: 'preference', metadata: { extractedScopes: ['chat'] } },
      preference: {
        conclusionDirectives: 'abc',
        conclusionDirectivesVector: [3],
        metadata: { extractedScopes: ['chat'] },
        suggestions: 'one\ntwo',
        type: 'preference',
      },
      preferenceId: 'pref-1',
    });
  });

  it('mirrors activity status, tags and metadata onto the base memory', async () => {
    const { model, service } = createService();

    await service.updateActivityMemory({
      id: 'act-1',
      set: {
        tags: ['ignored-in-favour-of-activity-tags'],
        withActivity: {
          feedback: 'great',
          metadata: { source: 'calendar' },
          status: 'completed',
          tags: ['meeting'],
        },
      },
    });

    expect(model.updateActivityEntry).toHaveBeenCalledWith({
      activity: {
        feedback: 'great',
        feedbackVector: [5],
        metadata: { source: 'calendar' },
        status: 'completed',
        tags: ['meeting'],
      },
      activityId: 'act-1',
      base: { metadata: { source: 'calendar' }, status: 'completed', tags: ['meeting'] },
    });
  });

  it("reports not found, without writing, when the id is missing or another user's", async () => {
    const model = createModel();
    model.updateActivityEntry.mockResolvedValueOnce(false);
    model.removePreferenceEntry.mockResolvedValueOnce(false);
    const { emitOutcome, service } = createService(model);

    const updated = await service.updateActivityMemory({
      id: 'foreign',
      set: { withActivity: {} },
    });
    const removed = await service.removePreferenceMemory({ id: 'foreign', reason: 'dup' });

    expect(updated).toEqual({ message: 'Activity memory not found', success: false });
    expect(removed).toEqual({ message: 'Preference memory not found', success: false });
    expect(emitOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ apiName: 'updateActivityMemory', status: 'failed' }),
    );
    expect(emitOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ apiName: 'removePreferenceMemory', status: 'failed' }),
    );
  });

  it.each([
    ['removeContextMemory', 'removeContextEntry', 'contextId'],
    ['removePreferenceMemory', 'removePreferenceEntry', 'preferenceId'],
    ['removeActivityMemory', 'removeActivityEntry', 'activityId'],
  ] as const)('%s removes through %s and emits a removed outcome', async (api, method, idKey) => {
    const { emitOutcome, model, service } = createService();

    const result = await service[api]({ id: 'row-1', reason: 'duplicate' });

    expect(model[method]).toHaveBeenCalledWith('row-1');
    expect(result).toEqual(
      expect.objectContaining({ [idKey]: 'row-1', reason: 'duplicate', success: true }),
    );
    expect(emitOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        apiName: api,
        relatedObjects: [{ objectId: 'row-1', objectType: 'memory', relation: 'removed' }],
        status: 'succeeded',
        toolAction: 'remove',
      }),
    );
  });

  it('returns a failure when the write throws', async () => {
    const model = createModel();
    model.updateContextEntry.mockRejectedValueOnce(new Error('db down'));
    const { emitOutcome, service } = createService(model);

    const result = await service.updateContextMemory({ id: 'ctx-1', set: { withContext: {} } });

    expect(result).toEqual({
      message: 'Failed to update context memory: db down',
      success: false,
    });
    expect(emitOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ errorReason: 'db down', status: 'failed' }),
    );
  });
});
