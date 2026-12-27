import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  embedUserMemoryTexts: vi.fn(),
  generateObject: vi.fn(),
  initModelRuntimeFromDB: vi.fn(),
  memory: {
    addIdentityEntry: vi.fn(),
    createActivityMemory: vi.fn(),
    createContextMemory: vi.fn(),
    createPreferenceMemory: vi.fn(),
    getAllIdentities: vi.fn(),
    searchActivities: vi.fn(),
    searchContexts: vi.fn(),
    searchPreferences: vi.fn(),
    updateIdentityEntry: vi.fn(),
    updatePreferenceEntry: vi.fn(),
  },
  topic: {
    claimAutoMemoryTopic: vi.fn(),
    listAutoMemoryMessages: vi.fn(),
    settleAutoMemoryTopic: vi.fn(),
  },
}));

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  LOCKED_MEMORY_WRITER_MODEL: { model: 'deepseek-flash', provider: 'lobehub' },
}));
vi.mock('@/business/server/autoMemory', () => ({
  AUTO_MEMORY_BILLING_METADATA: { billingMode: 'platform' },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn(function () {
    return mocks.topic;
  }),
}));
vi.mock('@/database/models/userMemory', () => ({
  UserMemoryModel: vi.fn(function () {
    return mocks.memory;
  }),
}));
vi.mock('@/server/globalConfig', () => ({ getServerDefaultFilesConfig: () => ({}) }));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: mocks.initModelRuntimeFromDB,
}));
vi.mock('../../embedding', () => ({ embedUserMemoryTexts: mocks.embedUserMemoryTexts }));

const { AutoMemoryService, buildTranscript, parseExtracted } = await import('../service');

const topic = { id: 'tpc_1', lastMessageAt: '2026-12-20T10:00:00.000Z' };
const listedAt = new Date('2026-12-20T11:00:00.000Z');
const message = (role: string, content: string | null) => ({
  content,
  createdAt: new Date(),
  id: `${role}-${content}`,
  role,
});
const process = () => new AutoMemoryService({} as never, 'user-1').processTopic(topic, listedAt);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.initModelRuntimeFromDB.mockResolvedValue({ generateObject: mocks.generateObject });
  mocks.embedUserMemoryTexts.mockImplementation(async ({ input }: { input: string[] }) =>
    input.map(() => [0.1]),
  );
  mocks.topic.claimAutoMemoryTopic.mockResolvedValue({ previous: {} });
  mocks.topic.listAutoMemoryMessages.mockResolvedValue([message('user', '以后都用中文回答')]);
  mocks.memory.getAllIdentities.mockResolvedValue([{ description: '在 A 公司', id: 'idt' }]);
  mocks.memory.searchPreferences.mockResolvedValue([{ conclusionDirectives: '英文', id: 'prf' }]);
  mocks.memory.searchContexts.mockResolvedValue([
    { description: '旧进度', id: 'ctx', title: '项目' },
  ]);
  mocks.memory.searchActivities.mockResolvedValue([]);
  mocks.memory.updatePreferenceEntry.mockResolvedValue(true);
  mocks.memory.updateIdentityEntry.mockResolvedValue(true);
});

describe('AutoMemoryService.processTopic', () => {
  it('runs one platform-paid call on the locked model and stores each layer', async () => {
    mocks.generateObject.mockResolvedValue({
      memories: [
        { content: 'c1', layer: 'context', replaces: '', title: 't1' },
        { content: 'c2', layer: 'activity', replaces: '', title: 't2' },
        { content: 'c3', layer: 'identity', replaces: '', title: 't3' },
        { content: 'c4', layer: 'preference', replaces: '', title: 't4' },
      ],
    });

    expect(await process()).toEqual({ created: 4, status: 'completed', updated: 0 });

    expect(mocks.initModelRuntimeFromDB).toHaveBeenCalledWith({}, 'user-1', 'lobehub');
    expect(mocks.generateObject).toHaveBeenCalledTimes(1);
    const [payload, options] = mocks.generateObject.mock.calls[0];
    expect(payload.model).toBe('deepseek-flash');
    expect(payload.messages[1].content).toContain('[P1] 英文');
    expect(payload.messages[1].content).toContain('- 项目：旧进度');
    expect(options.metadata).toEqual({
      billingMode: 'platform',
      topicId: 'tpc_1',
      trigger: 'memory',
    });
    for (const create of [
      mocks.memory.createContextMemory,
      mocks.memory.createActivityMemory,
      mocks.memory.addIdentityEntry,
      mocks.memory.createPreferenceMemory,
    ])
      expect(create).toHaveBeenCalledTimes(1);
    // The consolidation links evidence back to the conversation through sourceId.
    expect(mocks.memory.createContextMemory.mock.calls[0][0].context.metadata).toMatchObject({
      sourceId: 'tpc_1',
    });
    expect(mocks.topic.settleAutoMemoryTopic).toHaveBeenCalledWith(
      'tpc_1',
      expect.objectContaining({ lastMessageAt: topic.lastMessageAt, processedMemoryCount: 4 }),
      'completed',
    );
  });

  it('rewrites the stored preference it names and keeps the old wording', async () => {
    mocks.generateObject.mockResolvedValue({
      memories: [{ content: '中文', layer: 'preference', replaces: 'P1', title: '语言' }],
    });

    expect(await process()).toEqual({ created: 0, status: 'completed', updated: 1 });
    expect(mocks.memory.updatePreferenceEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        preference: expect.objectContaining({
          conclusionDirectives: '中文',
          metadata: { previousContent: '英文', updatedBySourceId: 'tpc_1' },
        }),
        preferenceId: 'prf',
      }),
    );
    expect(mocks.memory.createPreferenceMemory).not.toHaveBeenCalled();
  });

  it('adds instead when the label is unknown, of another layer, or the entry is gone', async () => {
    mocks.memory.updatePreferenceEntry.mockResolvedValue(false);
    mocks.generateObject.mockResolvedValue({
      memories: [
        { content: 'a', layer: 'preference', replaces: 'P9', title: 'a' },
        { content: 'b', layer: 'preference', replaces: 'I1', title: 'b' },
        { content: 'c', layer: 'preference', replaces: 'P1', title: 'c' },
      ],
    });

    expect(await process()).toEqual({ created: 3, status: 'completed', updated: 0 });
    expect(mocks.memory.updateIdentityEntry).not.toHaveBeenCalled();
  });

  it('completes without writing when nothing is worth keeping', async () => {
    mocks.generateObject.mockResolvedValue({ memories: [] });

    expect(await process()).toEqual({ created: 0, status: 'completed', updated: 0 });
  });

  it('does not read a topic another run has', async () => {
    mocks.topic.claimAutoMemoryTopic.mockResolvedValue(null);

    expect(await process()).toEqual({ status: 'skipped' });
    expect(mocks.generateObject).not.toHaveBeenCalled();
  });

  it('puts the topic back after a failure, and gives up on the third', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.generateObject.mockRejectedValue(new Error('upstream 503'));

    mocks.topic.claimAutoMemoryTopic.mockResolvedValue({ previous: { lastMessageAt: 'old' } });
    expect(await process()).toEqual({ error: 'upstream 503', status: 'failed' });
    expect(mocks.topic.settleAutoMemoryTopic).toHaveBeenLastCalledWith(
      'tpc_1',
      { error: 'upstream 503', failedAttempts: 1, lastMessageAt: 'old' },
      'failed',
    );

    mocks.topic.claimAutoMemoryTopic.mockResolvedValue({ previous: { failedAttempts: 2 } });
    await process();
    expect(mocks.topic.settleAutoMemoryTopic).toHaveBeenLastCalledWith(
      'tpc_1',
      {
        error: 'upstream 503',
        lastMessageAt: topic.lastMessageAt,
        lastRunAt: listedAt.toISOString(),
      },
      'failed',
    );
  });

  it('writes nothing when embedding the new memories fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.generateObject.mockResolvedValue({
      memories: [{ content: 'c', layer: 'context', replaces: '', title: 't' }],
    });
    mocks.embedUserMemoryTexts
      .mockResolvedValueOnce([[0.1]])
      .mockRejectedValueOnce(new Error('embedding down'));

    expect(await process()).toMatchObject({ status: 'failed' });
    expect(mocks.memory.createContextMemory).not.toHaveBeenCalled();
  });
});

describe('buildTranscript', () => {
  it('shortens each side and keeps the newest part of a very long conversation', () => {
    const text = buildTranscript([
      message('user', 'x'.repeat(5000)),
      message('assistant', 'y'.repeat(5000)),
      message('assistant', null),
    ]);
    expect(text).toBe(`[user] ${'x'.repeat(4000)}\n\n[assistant] ${'y'.repeat(1500)}`);

    const long = buildTranscript(
      Array.from({ length: 50 }).map((_, i) => message('user', `#${i} ${'z'.repeat(4000)}`)),
    );
    expect(long).toContain('#49 ');
    expect(long).not.toContain('#0 ');
    expect(long.length).toBeLessThan(121_000);
  });
});

describe('parseExtracted', () => {
  it('keeps at most four well-formed memories and rejects an answer without the list', () => {
    const ok = { content: 'c', layer: 'context', replaces: '', title: 't' };
    expect(parseExtracted({ memories: Array.from({ length: 6 }).fill(ok) })).toHaveLength(4);
    expect(
      parseExtracted({ memories: [{ ...ok, layer: 'secret' }, { ...ok, title: ' ' }, null] }),
    ).toEqual([]);
    expect(() => parseExtracted({})).toThrow('no memories list');
  });
});
