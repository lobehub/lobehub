// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { TopicSummaryModel } from '@/database/models/topicSummary';
import { messages, topics, users } from '@/database/schemas';

import { TopicAutoSummaryService } from './index';

const mocks = vi.hoisted(() => ({
  analyzeTopic: vi.fn(),
  generateObject: vi.fn(),
  redis: null as unknown,
}));

vi.mock('@/business/server/topicAnalysis', () => ({
  analyzeTopic: mocks.analyzeTopic,
  isTopicAnalysisEnabled: () => true,
}));
vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: class {
    generateObject = mocks.generateObject;
  },
}));
vi.mock('@/server/services/redis/client', () => ({
  getRedisServiceClient: async () => mocks.redis,
}));

const createMemoryRedis = () => {
  const store = new Map<string, string>();
  return {
    eval: async (_script: string, _keys: number, key: string, token: string) =>
      store.get(key) === token ? Number(store.delete(key)) : 0,
    set: async (key: string, value: string) => {
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
  };
};

const db = await getTestDB();
const userId = 'topic-summary-redelivery-user';
const topicId = 'tpc_redelivery';
const snapshot = {
  lastMessageId: 'msg_1',
  lastMessageUpdatedAt: '2026-07-31T10:00:00.402483Z',
  topicId,
};

const readTopic = async () => {
  const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
  return topic;
};

/** A model call that waits until the test answers it. */
const pendingCall = () => {
  let answer!: (summary: string) => void;
  const started = new Promise<void>((resolveStarted) => {
    mocks.generateObject.mockImplementationOnce(() => {
      resolveStarted();
      return new Promise((resolve) => {
        answer = (summary) => resolve({ description: summary, summary });
      });
    });
  });
  return { answer: (summary: string) => answer(summary), started };
};

describe('a topic summary that is delivered again while the first one still runs', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.redis = createMemoryRedis();
    mocks.analyzeTopic.mockReset();
    mocks.generateObject.mockReset().mockResolvedValue({ description: 'fast', summary: 'fast' });
    await db.delete(users);
    await db.insert(users).values({ id: userId });
    await db.insert(topics).values({ id: topicId, userId });
    await db.insert(messages).values({
      content: 'hello',
      id: snapshot.lastMessageId,
      role: 'user',
      topicId,
      updatedAt: sql`${snapshot.lastMessageUpdatedAt}::timestamptz`,
      userId,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls the model once and leaves the topic to the first run', async () => {
    const call = pendingCall();
    const service = new TopicAutoSummaryService(db, userId);
    const first = service.summarize(topicId);
    await call.started;

    expect(await service.summarize(topicId)).toEqual({ reason: 'inflight', summarized: false });
    expect(await service.summarize(topicId, { force: true })).toMatchObject({ reason: 'inflight' });
    expect((await readTopic()).metadata?.autoSummary).toBeUndefined();

    call.answer('first');
    expect(await first).toEqual({ summarized: true });
    expect((await readTopic()).historySummary).toBe('first');
    expect(await service.summarize(topicId)).toEqual({ reason: 'up-to-date', summarized: false });
    expect(mocks.generateObject).toHaveBeenCalledTimes(1);
  });

  it('frees the topic after a failed call', async () => {
    mocks.generateObject.mockRejectedValueOnce({
      error: { status: 502 },
      errorType: 'ProviderBizError',
    });
    const service = new TopicAutoSummaryService(db, userId);

    expect(await service.summarize(topicId)).toEqual({ reason: 'deferred', summarized: false });
    expect(await service.summarize(topicId)).not.toMatchObject({ reason: 'inflight' });
  });

  it('keeps the summary saved first when Redis cannot tell the two runs apart', async () => {
    mocks.redis = null;
    const call = pendingCall();
    const service = new TopicAutoSummaryService(db, userId);
    const slow = service.summarize(topicId);
    await call.started;
    expect(await service.summarize(topicId)).toEqual({ summarized: true });
    const saved = await readTopic();

    call.answer('slow');
    expect(await slow).toEqual({ reason: 'stale', summarized: false });
    expect(await readTopic()).toEqual(saved);
    expect(saved.historySummary).toBe('fast');
  });

  it('replaces a summary of the same messages only by force, and a failure always', async () => {
    const model = new TopicSummaryModel(db);
    const write = (summary: string, force?: boolean) =>
      model.updateSummaryIfCurrent({ ...snapshot, description: summary, force, summary });

    await model.markSummaryFailed({ ...snapshot, reason: 'StructuredOutputError' });
    expect(await write('after a failure')).toBe(true);
    expect(await write('again')).toBe(false);
    expect(await write('forced', true)).toBe(true);
    expect((await readTopic()).historySummary).toBe('forced');
  });

  /** Time limits the test ends by hand, by their length. */
  const manualLimits = () => {
    const limits = new Map<number, AbortController>();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const limit = new AbortController();
      limits.set(ms, limit);
      return limit.signal;
    });
    return limits;
  };

  /** A model call that never answers: its own time limit ends it. */
  const hangUntilLimit =
    (limits: Map<number, AbortController>) =>
    ({ signal }: { signal: AbortSignal }) =>
      new Promise<never>((_, reject) => {
        // A provider may map the abort to something that looks final.
        signal.addEventListener('abort', () => reject({ errorType: 'InvalidProviderAPIKey' }));
        for (const limit of limits.values()) if (limit.signal === signal) limit.abort();
      });

  it('asks the model once more when the first request gets no answer', async () => {
    const hang = hangUntilLimit(manualLimits());
    mocks.generateObject.mockImplementationOnce((_, options) => hang(options));

    expect(await new TopicAutoSummaryService(db, userId).summarize(topicId)).toEqual({
      summarized: true,
    });
    expect(mocks.generateObject).toHaveBeenCalledTimes(2);
    expect((await readTopic()).historySummary).toBe('fast');
  });

  it('does not repeat a request that failed before its time limit', async () => {
    mocks.generateObject.mockRejectedValue({
      error: { status: 502 },
      errorType: 'ProviderBizError',
    });

    expect(await new TopicAutoSummaryService(db, userId).summarize(topicId)).toEqual({
      reason: 'deferred',
      summarized: false,
    });
    expect(mocks.generateObject).toHaveBeenCalledTimes(1);
  });

  it('stops waiting for the model at the time limit and retries the topic later', async () => {
    const limits = manualLimits();
    const hang = hangUntilLimit(limits);
    mocks.generateObject.mockImplementation((_, options) => hang(options));

    expect(await new TopicAutoSummaryService(db, userId).summarize(topicId)).toEqual({
      reason: 'deferred',
      summarized: false,
    });
    expect(mocks.generateObject).toHaveBeenCalledTimes(2);
    // Below the 120 seconds after which the step is delivered again.
    expect(Math.max(...limits.keys())).toBe(90_000);
    expect((await readTopic()).metadata?.autoSummary?.lastMessageUpdatedAt).toBeUndefined();
  });

  it('puts the same time limit on the analysis', async () => {
    mocks.analyzeTopic.mockImplementation(hangUntilLimit(manualLimits()));

    expect(await new TopicAutoSummaryService(db, userId).analyze(topicId)).toEqual({
      analyzed: false,
      reason: 'deferred',
    });
    expect(mocks.analyzeTopic).toHaveBeenCalledTimes(2);
  });
});
