import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  UserPersonaVersionNotFoundError,
  UserPersonaVersionSnapshotMissingError,
} from '@/database/models/userMemory/persona';
import { userMemoryRouter } from '@/server/routers/lambda/userMemory';
import { AsyncTaskErrorType, AsyncTaskStatus, AsyncTaskType } from '@/types/asyncTask';
import { MemorySourceType } from '@/types/userMemory';

const mockFindActiveByType = vi.fn();
const mockCreate = vi.fn();
const mockUpdate = vi.fn();
const mockFindById = vi.fn();

const mockCountTopicsForMemoryExtractor = vi.fn();
const mockDeleteAll = vi.fn();
const mockDeletePersona = vi.fn();
const mockEnsureBackingDocument = vi.fn();
const mockGetLatestPersonaDocument = vi.fn();
const mockGetStory = vi.fn();
const mockListStories = vi.fn();
const mockListPersonaVersions = vi.fn();
const mockResetMemoryExtractStatus = vi.fn();
const mockRestorePersonaVersion = vi.fn();
const mockSavePersona = vi.fn();
const { mockTriggerProcessUsers } = vi.hoisted(() => ({
  mockTriggerProcessUsers: vi.fn(),
}));

vi.mock('@/database/models/asyncTask', () => ({
  AsyncTaskModel: vi.fn(function () {
    return {
      create: mockCreate,
      findById: mockFindById,
      findActiveByType: mockFindActiveByType,
      update: mockUpdate,
    };
  }),
  initUserMemoryExtractionMetadata: vi.fn(function (metadata) {
    return metadata;
  }),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn(function () {
    return {
      countTopicsForMemoryExtractor: mockCountTopicsForMemoryExtractor,
      resetMemoryExtractStatus: mockResetMemoryExtractStatus,
    };
  }),
}));

vi.mock('@/database/models/userMemory', () => ({
  UserMemoryActivityModel: vi.fn(function () {
    return {};
  }),
  UserMemoryContextModel: vi.fn(function () {
    return {};
  }),
  UserMemoryContextStoryModel: vi.fn(function () {
    return { getStory: mockGetStory, listStories: mockListStories };
  }),
  UserMemoryEntityError: class UserMemoryEntityError extends Error {},
  UserMemoryEntityModel: vi.fn(function () {
    return {};
  }),
  UserMemoryIdentityModel: vi.fn(function () {
    return {};
  }),
  UserMemoryModel: vi.fn(function () {
    return {
      deleteAll: mockDeleteAll,
    };
  }),
  UserMemoryPreferenceModel: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/database/models/userMemory/persona', () => ({
  UserPersonaVersionNotFoundError: class UserPersonaVersionNotFoundError extends Error {},
  UserPersonaVersionSnapshotMissingError: class UserPersonaVersionSnapshotMissingError extends Error {},
  UserPersonaModel: vi.fn(function () {
    return {
      deletePersona: mockDeletePersona,
      getLatestPersonaDocument: mockGetLatestPersonaDocument,
      listVersions: mockListPersonaVersions,
      restoreVersion: mockRestorePersonaVersion,
    };
  }),
}));

vi.mock('@/server/services/memory/userMemory/persona/document', () => ({
  PersonaDocumentService: vi.fn(function () {
    return {
      ensureBackingDocument: mockEnsureBackingDocument,
      listVersions: mockListPersonaVersions,
      restoreVersion: mockRestorePersonaVersion,
      savePersona: mockSavePersona,
    };
  }),
}));

vi.mock('@/envs/app', () => ({
  appEnv: {
    APP_URL: 'https://example.com',
    INTERNAL_APP_URL: 'https://internal.example.com',
  },
}));

vi.mock('@/server/globalConfig/parseMemoryExtractionConfig', () => ({
  parseMemoryExtractionConfig: vi.fn(function () {
    return {
      webhook: { baseUrl: 'https://internal.example.com' },
      upstashWorkflowExtraHeaders: { 'x-test': 'ok' },
    };
  }),
}));

vi.mock('@/server/services/memory/userMemory/extract', () => ({
  MemoryExtractionWorkflowService: {
    triggerProcessUsers: mockTriggerProcessUsers,
  },
  buildWorkflowPayloadInput: (payload: any) => payload,
  normalizeMemoryExtractionPayload: (payload: any) => payload,
}));

const createCaller = (ctxOverrides: Partial<any> = {}) => {
  const ctx = {
    serverDB: {} as any,
    userId: 'user-1',
    ...ctxOverrides,
  };

  return userMemoryRouter.createCaller(ctx);
};

describe('userMemoryRouter.requestMemoryFromChatTopic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTriggerProcessUsers.mockResolvedValue({ workflowRunId: 'workflow-run-1' });
  });

  it('dedupes when an active task exists', async () => {
    mockFindActiveByType.mockResolvedValue({
      id: 'existing-task',
      metadata: { progress: { completedTopics: 0, totalTopics: 1 } },
      status: AsyncTaskStatus.Pending,
    });

    const caller = createCaller();
    const result = await caller.requestMemoryFromChatTopic({});

    expect(result).toEqual({
      deduped: true,
      id: 'existing-task',
      metadata: { progress: { completedTopics: 0, totalTopics: 1 } },
      status: AsyncTaskStatus.Pending,
    });
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockTriggerProcessUsers).not.toHaveBeenCalled();
  });

  it('creates task and triggers workflow with user context and dates', async () => {
    mockFindActiveByType.mockResolvedValue(undefined);
    mockCreate.mockResolvedValue('new-task');
    mockCountTopicsForMemoryExtractor.mockResolvedValue(2);

    const caller = createCaller();
    const result = await caller.requestMemoryFromChatTopic({
      fromDate: new Date('2024-01-01'),
      toDate: new Date('2024-02-01'),
    });

    expect(mockCreate).toHaveBeenCalledWith({
      metadata: {
        progress: { completedTopics: 0, totalTopics: 2 },
        range: {
          from: new Date('2024-01-01').toISOString(),
          to: new Date('2024-02-01').toISOString(),
        },
        source: 'chat_topic',
      },
      status: AsyncTaskStatus.Pending,
      type: AsyncTaskType.UserMemoryExtractionWithChatTopic,
    });
    expect(mockTriggerProcessUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        asyncTaskId: 'new-task',
        baseUrl: 'https://internal.example.com',
        fromDate: new Date('2024-01-01'),
        sources: [MemorySourceType.ChatTopic],
        toDate: new Date('2024-02-01'),
        userIds: ['user-1'],
        userInitiated: true,
      }),
      { extraHeaders: { 'x-test': 'ok' } },
    );
    expect(mockUpdate).toHaveBeenCalledWith('new-task', {
      metadata: expect.objectContaining({
        control: {
          upstash: {
            workflowRunIds: ['workflow-run-1'],
          },
        },
      }),
    });
    expect(result).toMatchObject({
      deduped: false,
      id: 'new-task',
      status: AsyncTaskStatus.Pending,
    });
  });

  it('returns success immediately when no topics', async () => {
    mockFindActiveByType.mockResolvedValue(undefined);
    mockCountTopicsForMemoryExtractor.mockResolvedValue(0);
    mockCreate.mockResolvedValue('empty-task');

    const caller = createCaller();
    const result = await caller.requestMemoryFromChatTopic({});

    expect(result).toEqual({
      deduped: false,
      id: 'empty-task',
      metadata: {
        progress: { completedTopics: 0, totalTopics: 0 },
        range: { from: undefined, to: undefined },
        source: 'chat_topic',
      },
      status: AsyncTaskStatus.Success,
    });
    expect(mockTriggerProcessUsers).not.toHaveBeenCalled();
  });

  it('throws on invalid date range', async () => {
    const caller = createCaller();
    await expect(
      caller.requestMemoryFromChatTopic({
        fromDate: new Date('2024-02-02'),
        toDate: new Date('2024-01-01'),
      }),
    ).rejects.toBeInstanceOf(TRPCError);
  });
});

describe('userMemoryRouter.getMemoryExtractionTask', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('returns null when no active task', async () => {
    mockFindActiveByType.mockResolvedValue(undefined);

    const caller = createCaller();
    const result = await caller.getMemoryExtractionTask();

    expect(result).toBeNull();
  });

  it('returns active task with normalized metadata', async () => {
    mockFindActiveByType.mockResolvedValue({
      id: 'task-1',
      metadata: {
        progress: { completedTopics: 1, totalTopics: 4 },
        source: 'chat_topic',
      },
      status: AsyncTaskStatus.Processing,
      userId: 'user-1',
    });

    const caller = createCaller();
    const result = await caller.getMemoryExtractionTask();

    expect(result).toEqual({
      error: undefined,
      id: 'task-1',
      metadata: {
        progress: { completedTopics: 1, totalTopics: 4 },
        range: undefined,
        source: 'chat_topic',
      },
      status: AsyncTaskStatus.Processing,
    });
  });

  it('fetches by task id when provided', async () => {
    mockFindActiveByType.mockResolvedValue(undefined);
    mockFindById.mockResolvedValue({
      id: 'a0a0a0a0-a0a0-4a0a-a0a0-a0a0a0a0a0a0',
      metadata: {
        progress: { completedTopics: 2, totalTopics: 8 },
        source: 'chat_topic',
      },
      status: AsyncTaskStatus.Pending,
      userId: 'user-1',
    });

    const caller = createCaller();
    const result = await caller.getMemoryExtractionTask({
      taskId: 'a0a0a0a0-a0a0-4a0a-a0a0-a0a0a0a0a0a0',
    });

    expect(mockFindById).toHaveBeenCalledWith('a0a0a0a0-a0a0-4a0a-a0a0-a0a0a0a0a0a0');
    expect(result?.id).toBe('a0a0a0a0-a0a0-4a0a-a0a0-a0a0a0a0a0a0');
  });

  it('marks active task as error when topic-based timeout is exceeded', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-03-01T01:00:00.000Z'));

    mockFindActiveByType.mockResolvedValue({
      createdAt: new Date('2024-03-01T00:00:00.000Z'),
      id: 'task-timeout',
      metadata: {
        progress: { completedTopics: 1, totalTopics: 6 },
        source: 'chat_topic',
      },
      status: AsyncTaskStatus.Processing,
      userId: 'user-1',
    });

    const caller = createCaller();
    const result = await caller.getMemoryExtractionTask();

    expect(mockUpdate).toHaveBeenCalledWith(
      'task-timeout',
      expect.objectContaining({
        error: expect.objectContaining({
          body: expect.objectContaining({
            detail: expect.stringContaining('timed out after 30 minutes'),
          }),
          name: AsyncTaskErrorType.Timeout,
        }),
        status: AsyncTaskStatus.Error,
      }),
    );
    expect(result).toEqual({
      error: expect.objectContaining({
        body: expect.objectContaining({
          detail: expect.stringContaining('timed out after 30 minutes'),
        }),
        name: AsyncTaskErrorType.Timeout,
      }),
      id: 'task-timeout',
      metadata: {
        progress: { completedTopics: 1, totalTopics: 6 },
        range: undefined,
        source: 'chat_topic',
      },
      status: AsyncTaskStatus.Error,
    });
  });
});

describe('userMemoryRouter.deleteAll', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('purges all user memories through the aggregate model', async () => {
    mockDeleteAll.mockResolvedValue(undefined);
    mockDeletePersona.mockResolvedValue(undefined);
    mockResetMemoryExtractStatus.mockResolvedValue(undefined);

    const caller = createCaller();
    const result = await caller.deleteAll();

    expect(mockDeleteAll).toHaveBeenCalledOnce();
    expect(mockDeletePersona).toHaveBeenCalledOnce();
    expect(mockResetMemoryExtractStatus).toHaveBeenCalledOnce();
    expect(result).toEqual({ success: true });
  });
});

describe('userMemoryRouter persona versions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists the caller persona history projection', async () => {
    const versions = [
      {
        createdAt: new Date('2026-07-20T00:00:00.000Z'),
        id: 'history-1',
        nextVersion: 2,
        previousVersion: 1,
        snapshotPersona: '# Persona',
        snapshotTagline: 'Tagline',
      },
    ];
    mockListPersonaVersions.mockResolvedValue(versions);

    await expect(createCaller().listPersonaVersions()).resolves.toEqual(versions);
    expect(mockListPersonaVersions).toHaveBeenCalledWith();
  });

  it('returns the backing documentId from getPersona in personal scope', async () => {
    mockEnsureBackingDocument.mockResolvedValue({
      backingDocument: { id: 'doc_persona_1' },
      persona: { documentId: 'doc_persona_1', persona: '# Persona', tagline: 'Tagline' },
    });

    await expect(createCaller().getPersona()).resolves.toEqual({
      content: '# Persona',
      documentId: 'doc_persona_1',
      summary: 'Tagline',
    });
  });

  it('restores a historical snapshot as a new persona version', async () => {
    mockRestorePersonaVersion.mockResolvedValue({ document: { version: 4 } });

    await expect(createCaller().restorePersonaVersion({ historyId: 'history-1' })).resolves.toEqual(
      { historyId: 'history-1', personaVersion: 4 },
    );
    expect(mockRestorePersonaVersion).toHaveBeenCalledWith('history-1');
  });

  it('maps an unavailable persona version to not found', async () => {
    mockRestorePersonaVersion.mockRejectedValue(new UserPersonaVersionNotFoundError());

    await expect(
      createCaller().restorePersonaVersion({ historyId: 'history-missing' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('maps a missing persona snapshot to a failed precondition', async () => {
    mockRestorePersonaVersion.mockRejectedValue(new UserPersonaVersionSnapshotMissingError());

    await expect(
      createCaller().restorePersonaVersion({ historyId: 'history-incomplete' }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it.each(['listPersonaVersions', 'restorePersonaVersion'] as const)(
    'rejects %s in workspace scope',
    async (procedure) => {
      const caller = createCaller({ workspaceId: 'workspace-1' });
      const operation =
        procedure === 'listPersonaVersions'
          ? caller.listPersonaVersions()
          : caller.restorePersonaVersion({ historyId: 'history-1' });

      await expect(operation).rejects.toMatchObject({ code: 'FORBIDDEN' });
    },
  );
});

describe('userMemoryRouter.deletePersona', () => {
  beforeEach(() => vi.clearAllMocks());

  it('deletes only the caller persona without purging memories or resetting topics', async () => {
    mockDeletePersona.mockResolvedValue(undefined);
    await expect(createCaller().deletePersona()).resolves.toEqual({ success: true });
    expect(mockDeletePersona).toHaveBeenCalledOnce();
    expect(mockDeleteAll).not.toHaveBeenCalled();
    expect(mockResetMemoryExtractStatus).not.toHaveBeenCalled();
  });

  it('rejects workspace scope before deleting personal data', async () => {
    await expect(
      createCaller({ workspaceId: 'workspace-1' }).deletePersona(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockDeletePersona).not.toHaveBeenCalled();
  });

  it('propagates a failed deletion', async () => {
    mockDeletePersona.mockRejectedValueOnce(new Error('delete failed'));
    await expect(createCaller().deletePersona()).rejects.toThrow('delete failed');
    expect(mockDeleteAll).not.toHaveBeenCalled();
  });
});

describe('userMemoryRouter.updatePersona', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves persona content and summary as a manual user edit', async () => {
    mockSavePersona.mockResolvedValue({
      backingDocumentId: 'doc_persona_1',
      document: { persona: '# Updated', tagline: 'Staff Engineer', version: 2 },
      historyId: 'hist_1',
    });

    await expect(
      createCaller().updatePersona({
        content: '# Updated',
        operationId: 'op_123',
        summary: 'Staff Engineer',
      }),
    ).resolves.toEqual({
      content: '# Updated',
      documentId: 'doc_persona_1',
      historyId: 'hist_1',
      summary: 'Staff Engineer',
      version: 2,
    });

    expect(mockSavePersona).toHaveBeenCalledWith({
      editedBy: 'user',
      operationId: 'op_123',
      persona: '# Updated',
      saveSource: 'manual',
      tagline: 'Staff Engineer',
    });
  });

  it('reuses existing persona content when updating summary only', async () => {
    mockGetLatestPersonaDocument.mockResolvedValue({
      documentId: 'doc_persona_1',
      persona: 'Existing body',
      tagline: 'Old summary',
      version: 1,
    });
    mockSavePersona.mockResolvedValue({
      backingDocumentId: 'doc_persona_1',
      document: { persona: 'Existing body', tagline: 'New summary', version: 2 },
    });

    await expect(createCaller().updatePersona({ summary: 'New summary' })).resolves.toEqual({
      content: 'Existing body',
      documentId: 'doc_persona_1',
      historyId: null,
      summary: 'New summary',
      version: 2,
    });

    expect(mockSavePersona).toHaveBeenCalledWith({
      editedBy: 'user',
      operationId: undefined,
      persona: 'Existing body',
      saveSource: 'manual',
      tagline: 'New summary',
    });
  });

  it('throws NOT_FOUND when updating summary only and no persona exists', async () => {
    mockGetLatestPersonaDocument.mockResolvedValue(undefined);

    await expect(createCaller().updatePersona({ summary: 'New summary' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(mockSavePersona).not.toHaveBeenCalled();
  });

  it('rejects empty update payload', async () => {
    await expect(createCaller().updatePersona({})).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(mockSavePersona).not.toHaveBeenCalled();
  });

  it('rejects workspace scope before updating personal persona', async () => {
    await expect(
      createCaller({ workspaceId: 'workspace-1' }).updatePersona({ content: 'Blocked' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockSavePersona).not.toHaveBeenCalled();
  });
});

describe('userMemoryRouter context stories', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists the story cards of the caller', async () => {
    const list = { legacyCap: 100, legacyCount: 3, stories: [{ id: 'ctx-1' }] };
    mockListStories.mockResolvedValue(list);

    await expect(createCaller().getContextStories()).resolves.toEqual(list);
  });

  it('reads one story by id and passes a missing one through as null', async () => {
    mockGetStory.mockResolvedValueOnce({ dossiers: [], id: 'ctx-1' }).mockResolvedValueOnce(null);
    const caller = createCaller();

    await expect(caller.getContextStory({ id: 'ctx-1' })).resolves.toMatchObject({ id: 'ctx-1' });
    await expect(caller.getContextStory({ id: 'legacy-1' })).resolves.toBeNull();
    expect(mockGetStory.mock.calls).toEqual([['ctx-1'], ['legacy-1']]);
  });
});
