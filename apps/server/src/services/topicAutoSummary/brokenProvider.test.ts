// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { TopicSummaryModel } from '@/database/models/topicSummary';
import { messages, topics, users, userSettings } from '@/database/schemas';
import { createMemoryRedis } from '@/server/services/redis/memoryRedis.fake';

import { TopicAutoSummaryService } from './index';

const mocks = vi.hoisted(() => ({
  generateObject: vi.fn(),
  hasBudget: vi.fn(),
  redis: null as unknown,
}));

vi.mock('@/business/server/modelBudget', () => ({ hasBudgetForModelCall: mocks.hasBudget }));
vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: class {
    generateObject = mocks.generateObject;
  },
}));
vi.mock('@/server/services/redis/client', () => ({
  getRedisServiceClient: async () => mocks.redis,
}));

const db = await getTestDB();
const userId = 'broken-provider-user';
const badGateway = { error: { status: 502 }, errorType: 'ProviderBizError' };

const listIds = async () => {
  const candidates = await new TopicSummaryModel(db).listCandidates({
    idleBefore: new Date('2026-07-31T11:00:00Z'),
    limit: 20,
    topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
  });
  return candidates.map(({ id }) => id);
};

const service = () => new TopicAutoSummaryService(db, userId);
const seed = async (count: number) => {
  const ids = Array.from({ length: count }, (_, index) => `tpc_${index}`);
  await db
    .insert(topics)
    .values(ids.map((id) => ({ createdAt: new Date('2026-07-31T00:00:00Z'), id, userId })));
  await db.insert(messages).values(
    ids.map((id) => ({
      content: id,
      id: `msg_${id}`,
      role: 'user',
      topicId: id,
      updatedAt: sql`'2026-07-31T10:00:00.402483Z'::timestamptz`,
      userId,
    })),
  );
  return ids;
};
const markerOf = async (id: string) => {
  const [topic] = await db.select().from(topics).where(eq(topics.id, id));
  return topic.metadata?.autoSummary;
};

describe('topic summary with a provider that keeps failing', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T04:00:00Z'));
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    mocks.redis = createMemoryRedis();
    mocks.hasBudget.mockReset().mockResolvedValue(true);
    mocks.generateObject.mockReset().mockRejectedValue(badGateway);
    await db.delete(users);
    await db.insert(users).values({ id: userId });
    await db.insert(userSettings).values({
      id: userId,
      systemAgent: { topicAutoSummary: { enabled: true, model: 'gemini', provider: 'own' } },
    });
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await db.delete(users);
  });

  it('stops calling after three failures, sends one probe and recovers', async () => {
    const ids = await seed(8);

    const results = [];
    for (const id of ids) results.push((await service().summarize(id)).reason);
    expect(results).toEqual([
      ...Array.from({ length: 3 }, () => 'deferred'),
      ...Array.from({ length: 5 }, () => 'breaker-open'),
    ]);
    expect(mocks.generateObject).toHaveBeenCalledTimes(3);
    expect(await service().payerStatus()).toBe('paused');
    expect(warn).toHaveBeenCalledWith(
      `[topic-auto-summary] ${JSON.stringify({
        coolingUntil: '2026-12-28T04:30:00.000Z',
        event: 'topic_auto_summary.breaker_open',
        model: 'gemini',
        provider: 'own',
        userId,
      })}`,
    );
    // A topic turned away by the breaker used no attempt and stays a candidate.
    expect(await markerOf(ids[7])).toBeUndefined();
    expect(await listIds()).toEqual(ids.slice(3));

    // The first probe fails: open again, for an hour.
    vi.setSystemTime(new Date('2026-12-28T05:00:00Z'));
    expect(await service().payerStatus()).toBe('probe');
    expect((await service().summarize(ids[3])).reason).toBe('deferred');
    expect((await service().summarize(ids[4])).reason).toBe('breaker-open');
    expect(mocks.generateObject).toHaveBeenCalledTimes(4);

    // The second one gets an answer.
    vi.setSystemTime(new Date('2026-12-28T06:00:00Z'));
    mocks.generateObject.mockResolvedValue({ description: 'd', summary: 's' });
    expect(await service().summarize(ids[4])).toEqual({ summarized: true });
    expect(await service().payerStatus()).toBe('ready');
    expect(await service().summarize(ids[5])).toEqual({ summarized: true });
    // Everything left is due: the first three since 04:50, the failed probe since 05:50.
    expect(await listIds()).toEqual([...ids.slice(0, 4), ...ids.slice(6)]);
  });

  it('gives a topic three attempts, 1 h and 4 h apart, then waits for a new message', async () => {
    // Without Redis, so only the limit of the topic itself is at work.
    mocks.redis = null;
    const [id] = await seed(1);

    expect((await service().summarize(id)).reason).toBe('deferred');
    expect((await markerOf(id))?.retry).toMatchObject({
      attemptCount: 1,
      failureReason: 'ProviderBizError',
      nextAttemptAt: '2026-12-28T04:50:00.000Z',
    });
    // Queued twice: the second job must not use up the next attempt.
    expect((await service().summarize(id)).reason).toBe('deferred');
    expect(mocks.generateObject).toHaveBeenCalledTimes(1);

    expect(await listIds()).toEqual([]);
    vi.setSystemTime(new Date('2026-12-28T05:00:00Z'));
    expect(await listIds()).toEqual([id]);
    await service().summarize(id);
    expect((await markerOf(id))?.retry).toMatchObject({
      attemptCount: 2,
      nextAttemptAt: '2026-12-28T08:50:00.000Z',
    });

    vi.setSystemTime(new Date('2026-12-28T09:00:00Z'));
    expect((await service().summarize(id)).reason).toBe('retries-exhausted');
    expect(await markerOf(id)).toMatchObject({
      attemptCount: 3,
      failureReason: 'ProviderBizError',
      lastMessageId: `msg_${id}`,
    });
    expect(await listIds()).toEqual([]);
    expect(await service().summarize(id)).toMatchObject({ reason: 'up-to-date' });
    expect(mocks.generateObject).toHaveBeenCalledTimes(3);

    await db.insert(messages).values({
      content: 'new',
      id: 'msg_new',
      role: 'user',
      topicId: id,
      updatedAt: new Date('2026-07-31T10:30:00Z'),
      userId,
    });
    expect(await listIds()).toEqual([id]);
    mocks.generateObject.mockResolvedValue({ description: 'd', summary: 's' });
    expect(await service().summarize(id)).toEqual({ summarized: true });
  });

  it('does not count refusals and missing budget as failures of the provider', async () => {
    const ids = await seed(6);
    mocks.generateObject.mockRejectedValue({ errorType: 'InvalidProviderAPIKey' });
    for (const id of ids.slice(0, 3))
      expect((await service().summarize(id)).reason).toBe('provider-rejected');
    mocks.generateObject.mockRejectedValue({ errorType: 'FreePlanLimit' });
    for (const id of ids.slice(3))
      expect((await service().summarize(id)).reason).toBe('insufficient-budget');

    expect(await service().payerStatus()).toBe('ready');
    expect(await listIds()).toEqual(ids.slice(3));
  });

  it('lets an operator force a run through the breaker and the wait', async () => {
    const ids = await seed(3);
    for (const id of ids) await service().summarize(id);
    expect(await service().payerStatus({ force: true })).toBe('ready');

    mocks.generateObject.mockResolvedValue({ description: 'd', summary: 's' });
    expect(await service().summarize(ids[0], { force: true })).toEqual({ summarized: true });
  });
});
