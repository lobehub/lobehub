// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { TopicAnalysisModel } from '@/database/models/topicAnalysis';
import { TopicSummaryModel } from '@/database/models/topicSummary';
import { messages, topics, users } from '@/database/schemas';

import { TopicAutoSummaryService } from './index';

const mocks = vi.hoisted(() => ({ generateObject: vi.fn() }));

vi.mock('@/business/server/topicAnalysis', () => ({
  analyzeTopic: async () => ({
    category: 'coding',
    model: 'm',
    provider: 'p',
    taxonomyVersion: 'v1',
  }),
  isTopicAnalysisEnabled: () => true,
}));
vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: class {
    generateObject = mocks.generateObject;
  },
}));

// The read, the write fence and the dispatch query have to agree on one timestamp, which a mocked
// database cannot show.
const db = await getTestDB();
const userId = 'topic-summary-snapshot-user';
const topicId = 'tpc_snapshot';

const listIds = async () => {
  const candidates = await new TopicSummaryModel(db).listCandidates({
    idleBefore: new Date('2026-07-31T11:00:00Z'),
    limit: 20,
    topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
  });
  return candidates.map(({ id }) => id);
};

const addMessages = (ids: string[], updatedAt: string) =>
  db.insert(messages).values(
    ids.map((id) => ({
      content: id,
      id,
      role: 'user',
      topicId,
      updatedAt: sql`${updatedAt}::timestamptz`,
      userId,
    })),
  );

describe('TopicAutoSummaryService on a real database', () => {
  beforeEach(async () => {
    mocks.generateObject.mockReset();
    mocks.generateObject.mockResolvedValue({ description: 'd', summary: 's' });
    await db.delete(users);
    await db.insert(users).values({ id: userId });
    await db
      .insert(topics)
      .values({ createdAt: new Date('2026-07-31T00:00:00Z'), id: topicId, userId });
  });

  it.each([
    ['a message with microseconds', ['msg_1'], '2026-07-31T10:00:00.402483Z'],
    // Inserted out of id order, so the row Postgres returns first is not the greatest id.
    ['messages sharing one timestamp', ['msg_2', 'msg_3', 'msg_1'], '2026-07-31T10:00:00.014Z'],
  ])('summarizes and analyzes once for %s', async (_, ids, updatedAt) => {
    await addMessages(ids, updatedAt);
    expect(await listIds()).toEqual([topicId]);
    const service = new TopicAutoSummaryService(db, userId);

    expect(await service.summarize(topicId)).toEqual({ summarized: true });
    expect(await service.analyze(topicId)).toEqual({ analyzed: true });

    const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
    expect(topic.historySummary).toBe('s');
    expect(topic.metadata?.autoSummary?.lastMessageId).toBe(ids.toSorted().at(-1));
    expect(await new TopicAnalysisModel(db, userId).findByTopic(topicId, 'v1')).toBeDefined();
    expect(await listIds()).toEqual([]);
  });

  it('does not pay again when the same topic was queued twice', async () => {
    await addMessages(['msg_1'], '2026-07-31T10:00:00.402483Z');
    const service = new TopicAutoSummaryService(db, userId);
    await service.summarize(topicId);

    expect(await service.summarize(topicId)).toEqual({ reason: 'up-to-date', summarized: false });
    expect(mocks.generateObject).toHaveBeenCalledTimes(1);

    expect(await service.summarize(topicId, { force: true })).toEqual({ summarized: true });
    await addMessages(['msg_2'], '2026-07-31T10:05:00Z');
    expect(await service.summarize(topicId)).toEqual({ summarized: true });
    expect(mocks.generateObject).toHaveBeenCalledTimes(3);
  });

  it('drops the summary, says so and keeps the topic listed when a message arrives meanwhile', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await addMessages(['msg_1'], '2026-07-31T10:00:00.402483Z');
    mocks.generateObject.mockImplementation(async () => {
      await addMessages(['msg_2'], '2026-07-31T10:00:00.402484Z');
      return { description: 'd', summary: 's' };
    });

    const result = await new TopicAutoSummaryService(db, userId).summarize(topicId);

    expect(result).toEqual({ reason: 'stale', summarized: false });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('"event":"topic_auto_summary.summarize_stale"'),
    );
    expect(await listIds()).toEqual([topicId]);
    warn.mockRestore();
  });
});
