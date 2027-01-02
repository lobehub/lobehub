// @vitest-environment node
import type { TopicAnalysisResult, TopicAnalysisReview } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { messages, topicAnalyses, topics, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { decodeReviewedTopicAnalysisCursor, TopicAnalysisModel } from '../topicAnalysis';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'topic-analysis-user';
const otherUserId = 'topic-analysis-user-2';
const workspaceId = 'topic-analysis-ws';
const topicId = 'tpc_analysis_1';
const workspaceTopicId = 'tpc_analysis_ws';

const personalModel = new TopicAnalysisModel(serverDB, userId);
const workspaceModel = new TopicAnalysisModel(serverDB, userId, workspaceId);

const result = (overrides: Partial<TopicAnalysisResult> = {}): TopicAnalysisResult => ({
  category: 'coding',
  intent: 'doing',
  labels: { collaboration: 'directive' },
  metadata: { promptVersion: 'p1' },
  model: 'model-a',
  outcome: 'success',
  provider: 'provider-a',
  taxonomyVersion: 'v1',
  ...overrides,
});

const T1 = new Date('2026-10-30T10:00:00Z');
const T2 = new Date('2026-10-30T11:00:00Z');
const snapshot = { lastMessageId: 'msg_1', lastMessageUpdatedAt: T1.toISOString() };
const newerSnapshot = { lastMessageId: 'msg_2', lastMessageUpdatedAt: T2.toISOString() };

/** A newer reply on the personal topic; msg_1 is seeded in beforeEach. */
const addNewerMessage = () =>
  serverDB
    .insert(messages)
    .values({ content: 'second', id: 'msg_2', role: 'assistant', topicId, updatedAt: T2, userId });

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(workspaces);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB
    .insert(workspaces)
    .values([{ id: workspaceId, name: 'Test WS', primaryOwnerId: userId, slug: 'analysis-ws' }]);
  await serverDB.insert(topics).values([
    { id: topicId, userId },
    { id: workspaceTopicId, userId, workspaceId },
  ]);
  await serverDB.insert(messages).values([
    { content: 'first', id: 'msg_1', role: 'user', topicId, updatedAt: T1, userId },
    {
      content: 'ws',
      id: 'msg_ws',
      role: 'user',
      topicId: workspaceTopicId,
      updatedAt: T1,
      userId,
      workspaceId,
    },
  ]);
});

afterEach(async () => {
  await serverDB.delete(messages);
  await serverDB.delete(topicAnalyses);
  await serverDB.delete(topics);
  await serverDB.delete(users);
  await serverDB.delete(workspaces);
});

describe('TopicAnalysisModel', () => {
  it('saves an analysis with its message snapshot', async () => {
    await personalModel.save({ ...snapshot, result: result(), topicId });

    const row = await personalModel.findByTopic(topicId, 'v1');
    expect(row).toMatchObject({
      category: 'coding',
      intent: 'doing',
      labels: { collaboration: 'directive' },
      lastMessageId: 'msg_1',
      metadata: { promptVersion: 'p1' },
      model: 'model-a',
      outcome: 'success',
      provider: 'provider-a',
      secondaryCategory: null,
      userId,
      workspaceId: null,
    });
    expect(row?.lastMessageUpdatedAt?.toISOString()).toBe('2026-10-30T10:00:00.000Z');
  });

  it('stores nulls when the optional classification fields are omitted', async () => {
    await personalModel.save({
      ...snapshot,
      result: {
        category: 'coding',
        model: 'model-a',
        provider: 'provider-a',
        taxonomyVersion: 'v1',
      },
      topicId,
    });

    expect(await personalModel.findByTopic(topicId, 'v1')).toMatchObject({
      intent: null,
      labels: null,
      metadata: null,
      outcome: null,
      secondaryCategory: null,
    });
  });

  it('replaces the analysis for the same taxonomy version instead of duplicating it', async () => {
    await addNewerMessage();
    await personalModel.save({ ...snapshot, result: result(), topicId });
    await personalModel.save({
      ...newerSnapshot,
      result: result({ category: 'research', intent: 'asking', outcome: null }),
      topicId,
    });

    const rows = await serverDB.select().from(topicAnalyses);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: 'research',
      intent: 'asking',
      lastMessageId: 'msg_2',
      outcome: null,
    });
  });

  it('rejects an overlapping run that analyzed an older snapshot', async () => {
    await addNewerMessage();
    await personalModel.save({
      ...newerSnapshot,
      result: result({ category: 'research' }),
      topicId,
    });

    const stale = await personalModel.save({ ...snapshot, result: result(), topicId });

    expect(stale).toBeUndefined();
    expect(await personalModel.findByTopic(topicId, 'v1')).toMatchObject({
      category: 'research',
      lastMessageId: 'msg_2',
    });
  });

  it('accepts a fresh analysis after the newest message was removed', async () => {
    await addNewerMessage();
    await personalModel.save({
      ...newerSnapshot,
      result: result({ category: 'research' }),
      topicId,
    });
    // The newest message goes to the recycle bin, so the latest remaining one is older.
    await serverDB.update(messages).set({ isDeleted: true }).where(eq(messages.id, 'msg_2'));

    const fresh = await personalModel.save({ ...snapshot, result: result(), topicId });

    expect(fresh).toBeDefined();
    expect(await personalModel.findByTopic(topicId, 'v1')).toMatchObject({
      category: 'coding',
      lastMessageId: 'msg_1',
    });
  });

  it('does not record a first analysis whose messages changed while it ran', async () => {
    await serverDB
      .update(messages)
      .set({ content: 'edited', updatedAt: T2 })
      .where(eq(messages.id, 'msg_1'));

    expect(await personalModel.save({ ...snapshot, result: result(), topicId })).toBeUndefined();
    expect(await serverDB.select().from(topicAnalyses)).toHaveLength(0);
  });

  it('does not record a first analysis whose messages were all removed', async () => {
    await serverDB.update(messages).set({ isDeleted: true }).where(eq(messages.id, 'msg_1'));

    expect(await personalModel.save({ ...snapshot, result: result(), topicId })).toBeUndefined();
    expect(await serverDB.select().from(topicAnalyses)).toHaveLength(0);
  });

  it('keeps one row per taxonomy version', async () => {
    await personalModel.save({ ...snapshot, result: result(), topicId });
    await personalModel.save({ ...snapshot, result: result({ taxonomyVersion: 'v2' }), topicId });

    expect(await serverDB.select().from(topicAnalyses)).toHaveLength(2);
    expect((await personalModel.findByTopic(topicId, 'v2'))?.taxonomyVersion).toBe('v2');
  });

  it('scopes reads to the owner and workspace', async () => {
    await workspaceModel.save({
      lastMessageId: 'msg_ws',
      lastMessageUpdatedAt: T1.toISOString(),
      result: result(),
      topicId: workspaceTopicId,
    });

    expect((await workspaceModel.findByTopic(workspaceTopicId, 'v1'))?.workspaceId).toBe(
      workspaceId,
    );
    expect(await personalModel.findByTopic(workspaceTopicId, 'v1')).toBeUndefined();
    expect(
      await new TopicAnalysisModel(serverDB, otherUserId, workspaceId).findByTopic(
        workspaceTopicId,
        'v1',
      ),
    ).toBeUndefined();
  });

  it('is removed together with its topic', async () => {
    await personalModel.save({ ...snapshot, result: result(), topicId });
    await serverDB.delete(topics);

    expect(await serverDB.select().from(topicAnalyses)).toHaveLength(0);
  });

  describe('topic usage snapshot', () => {
    beforeEach(async () => {
      // Count only the messages each case inserts.
      await serverDB.delete(messages);
    });

    it('reads the topic totals and counts live messages by role', async () => {
      await serverDB
        .update(topics)
        .set({
          model: 'gpt-x',
          provider: 'openai',
          totalCost: 0.0123,
          totalInputTokens: 900,
          totalOutputTokens: 100,
          totalTokens: 1000,
          usage: { llm: { apiCalls: 3 } },
        })
        .where(eq(topics.id, topicId));
      await serverDB.insert(messages).values([
        { content: 'q1', role: 'user', topicId, userId },
        { content: 'a1', role: 'assistant', topicId, userId },
        { content: 'run', role: 'tool', topicId, userId },
        { content: 'run', role: 'tool', topicId, userId },
        { content: 'q2', role: 'user', topicId, userId },
        { content: 'trashed', isDeleted: true, role: 'user', topicId, userId },
      ]);

      expect(await personalModel.snapshotTopicUsage(topicId)).toEqual({
        assistantMessages: 1,
        llmCalls: 3,
        toolCalls: 2,
        topicModel: 'gpt-x',
        topicProvider: 'openai',
        totalCost: 0.0123,
        totalInputTokens: 900,
        totalOutputTokens: 100,
        totalTokens: 1000,
        userMessages: 2,
      });
    });

    it('keeps unmeasured totals null instead of zero', async () => {
      expect(await personalModel.snapshotTopicUsage(topicId)).toMatchObject({
        assistantMessages: 0,
        llmCalls: null,
        totalCost: null,
        totalTokens: null,
        userMessages: 0,
      });
    });

    it('returns undefined when the topic no longer exists', async () => {
      expect(await personalModel.snapshotTopicUsage('tpc_missing')).toBeUndefined();
    });

    it('stores the snapshot with the analysis', async () => {
      const usage = {
        assistantMessages: 4,
        llmCalls: 5,
        toolCalls: 6,
        topicModel: 'gpt-x',
        topicProvider: 'openai',
        totalCost: 1.5,
        totalInputTokens: 70,
        totalOutputTokens: 30,
        totalTokens: 100,
        userMessages: 3,
      };

      await serverDB
        .insert(messages)
        .values({ content: 'first', id: 'msg_1', role: 'user', topicId, updatedAt: T1, userId });
      await personalModel.save({ ...snapshot, result: result(), topicId, usage });

      expect(await personalModel.findByTopic(topicId, 'v1')).toMatchObject(usage);
    });
  });

  describe('reviews', () => {
    const review = (overrides: Partial<TopicAnalysisReview> = {}): TopicAnalysisReview => ({
      expected: {},
      modelSnapshot: {
        analyzedAt: '2026-10-30T12:00:00.000Z',
        category: 'coding',
        collaborationMode: 'directive',
        intent: 'doing',
        model: 'model-a',
        outcome: 'success',
        promptVersion: 'p1',
        secondaryCategory: null,
      },
      reviewedAt: '2026-11-01T00:00:00.000Z',
      verdict: 'correct',
      ...overrides,
    });
    const key = { taxonomyVersion: 'v1', topicId };

    beforeEach(async () => {
      await personalModel.save({ ...snapshot, result: result(), topicId });
    });

    it('finds an analysis without an owner scope', async () => {
      await workspaceModel.save({
        lastMessageId: 'msg_ws',
        lastMessageUpdatedAt: T1.toISOString(),
        result: result(),
        topicId: workspaceTopicId,
      });

      expect(
        await TopicAnalysisModel.findByTopicVersion(serverDB, workspaceTopicId, 'v1'),
      ).toMatchObject({ topicId: workspaceTopicId, userId, workspaceId });
      expect(await TopicAnalysisModel.findByTopicVersion(serverDB, topicId, 'v2')).toBeUndefined();
    });

    it('sets one source without touching the analysis or its updatedAt', async () => {
      const before = await TopicAnalysisModel.findByTopicVersion(serverDB, topicId, 'v1');
      const human = review({ note: 'looks right', reviewer: 'user_reviewer' });

      const row = await TopicAnalysisModel.setReview(serverDB, {
        ...key,
        review: human,
        source: 'human',
      });

      expect(row?.review).toEqual({ human });
      expect(row).toMatchObject({ category: 'coding', intent: 'doing', outcome: 'success' });
      expect(row?.updatedAt.toISOString()).toBe(before?.updatedAt.toISOString());
    });

    it('keeps each source apart and replaces only the one written', async () => {
      const human = review();
      const judge = review({
        expected: { category: 'research', collaborationMode: 'validation' },
        reviewer: 'judge-model',
        verdict: 'corrected',
      });
      await TopicAnalysisModel.setReview(serverDB, { ...key, review: human, source: 'human' });
      await TopicAnalysisModel.setReview(serverDB, { ...key, review: judge, source: 'judge' });

      const replacement = review({
        expected: { outcome: 'partial' },
        reviewedAt: '2026-11-02T00:00:00.000Z',
        verdict: 'unsure',
      });
      const row = await TopicAnalysisModel.setReview(serverDB, {
        ...key,
        review: replacement,
        source: 'human',
      });

      expect(row?.review).toEqual({ human: replacement, judge });
    });

    it('removes one source and clears the column after the last one', async () => {
      const human = review();
      const judge = review({ reviewer: 'judge-model' });
      await TopicAnalysisModel.setReview(serverDB, { ...key, review: human, source: 'human' });
      await TopicAnalysisModel.setReview(serverDB, { ...key, review: judge, source: 'judge' });

      expect(
        (await TopicAnalysisModel.setReview(serverDB, { ...key, review: null, source: 'human' }))
          ?.review,
      ).toEqual({ judge });
      expect(
        (await TopicAnalysisModel.setReview(serverDB, { ...key, review: null, source: 'judge' }))
          ?.review,
      ).toBeNull();
      // Removing a review that is not there is a no-op on an unreviewed analysis.
      expect(
        (await TopicAnalysisModel.setReview(serverDB, { ...key, review: null, source: 'judge' }))
          ?.review,
      ).toBeNull();
    });

    it('returns null when the topic has no analysis under that version', async () => {
      expect(
        await TopicAnalysisModel.setReview(serverDB, {
          review: review(),
          source: 'human',
          taxonomyVersion: 'v2',
          topicId,
        }),
      ).toBeNull();
      expect(
        await TopicAnalysisModel.setReview(serverDB, {
          review: null,
          source: 'human',
          taxonomyVersion: 'v1',
          topicId: 'tpc_missing',
        }),
      ).toBeNull();
    });

    it('keeps the review when the topic is analyzed again', async () => {
      const human = review({ expected: { category: 'research' }, verdict: 'corrected' });
      await TopicAnalysisModel.setReview(serverDB, { ...key, review: human, source: 'human' });
      await addNewerMessage();

      const reanalyzed = await personalModel.save({
        ...newerSnapshot,
        result: result({ category: 'research' }),
        topicId,
      });

      expect(reanalyzed).toMatchObject({ category: 'research', review: { human } });
    });

    it('is removed with its reviews when the topic, user or workspace goes', async () => {
      await workspaceModel.save({
        lastMessageId: 'msg_ws',
        lastMessageUpdatedAt: T1.toISOString(),
        result: result(),
        topicId: workspaceTopicId,
      });
      await TopicAnalysisModel.setReview(serverDB, { ...key, review: review(), source: 'human' });
      await TopicAnalysisModel.setReview(serverDB, {
        review: review(),
        source: 'judge',
        taxonomyVersion: 'v1',
        topicId: workspaceTopicId,
      });

      await serverDB.delete(workspaces).where(eq(workspaces.id, workspaceId));
      expect(await serverDB.select().from(topicAnalyses)).toHaveLength(1);

      await serverDB.delete(users).where(eq(users.id, userId));
      expect(await serverDB.select().from(topicAnalyses)).toHaveLength(0);
    });

    describe('listReviewed', () => {
      const topicIds = ['tpc_review_a', 'tpc_review_b', 'tpc_review_c'];

      beforeEach(async () => {
        // Three more analyzed topics under v1, plus one under v2.
        await serverDB.insert(topics).values(topicIds.map((id) => ({ id, userId })));
        await serverDB.insert(topicAnalyses).values([
          ...topicIds.map((id) => ({
            category: 'coding',
            taxonomyVersion: 'v1',
            topicId: id,
            userId,
          })),
          { category: 'coding', taxonomyVersion: 'v2', topicId: 'tpc_review_a', userId },
        ]);
        const at = (day: number) => `2026-11-0${day}T00:00:00.000Z`;
        const write = (id: string, source: 'human' | 'judge', day: number, version = 'v1') =>
          TopicAnalysisModel.setReview(serverDB, {
            review: review({ reviewedAt: at(day) }),
            source,
            taxonomyVersion: version,
            topicId: id,
          });

        await write('tpc_review_a', 'human', 1);
        await write('tpc_review_a', 'judge', 5);
        await write('tpc_review_b', 'human', 3);
        await write('tpc_review_c', 'judge', 4);
        await write('tpc_review_a', 'human', 9, 'v2');
        // `topicId` (from the outer beforeEach) stays unreviewed.
      });

      const topicsOf = (items: { topicId: string }[]) => items.map((item) => item.topicId);

      it('lists reviewed analyses of one version, newest review first', async () => {
        const { items, nextCursor } = await TopicAnalysisModel.listReviewed(serverDB, {
          limit: 10,
          taxonomyVersion: 'v1',
        });

        expect(topicsOf(items)).toEqual(['tpc_review_a', 'tpc_review_c', 'tpc_review_b']);
        expect(nextCursor).toBeNull();
      });

      it("filters by source and orders by that source's review time", async () => {
        const human = await TopicAnalysisModel.listReviewed(serverDB, {
          limit: 10,
          source: 'human',
          taxonomyVersion: 'v1',
        });
        const judge = await TopicAnalysisModel.listReviewed(serverDB, {
          limit: 10,
          source: 'judge',
          taxonomyVersion: 'v1',
        });

        expect(topicsOf(human.items)).toEqual(['tpc_review_b', 'tpc_review_a']);
        expect(topicsOf(judge.items)).toEqual(['tpc_review_a', 'tpc_review_c']);
      });

      it('pages with the cursor', async () => {
        const first = await TopicAnalysisModel.listReviewed(serverDB, {
          limit: 2,
          taxonomyVersion: 'v1',
        });
        expect(topicsOf(first.items)).toEqual(['tpc_review_a', 'tpc_review_c']);
        expect(decodeReviewedTopicAnalysisCursor(first.nextCursor!)).toEqual({
          id: first.items[1].id,
          reviewedAt: '2026-11-04T00:00:00.000Z',
        });

        const second = await TopicAnalysisModel.listReviewed(serverDB, {
          cursor: first.nextCursor!,
          limit: 2,
          taxonomyVersion: 'v1',
        });
        expect(topicsOf(second.items)).toEqual(['tpc_review_b']);
        expect(second.nextCursor).toBeNull();
      });

      it('breaks review-time ties by id', async () => {
        await TopicAnalysisModel.setReview(serverDB, {
          review: review({ reviewedAt: '2026-11-04T00:00:00.000Z' }),
          source: 'human',
          taxonomyVersion: 'v1',
          topicId: 'tpc_review_b',
        });

        const pages: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await TopicAnalysisModel.listReviewed(serverDB, {
            cursor,
            limit: 1,
            taxonomyVersion: 'v1',
          });
          pages.push(...topicsOf(page.items));
          cursor = page.nextCursor ?? undefined;
        } while (cursor);

        expect(pages).toHaveLength(3);
        expect(new Set(pages)).toEqual(new Set(topicIds));
        expect(pages[0]).toBe('tpc_review_a');
      });

      it('rejects a cursor it did not produce', async () => {
        await expect(
          TopicAnalysisModel.listReviewed(serverDB, {
            cursor: 'not-a-cursor',
            limit: 10,
            taxonomyVersion: 'v1',
          }),
        ).rejects.toThrow(TypeError);
        expect(decodeReviewedTopicAnalysisCursor('2026-11-01T00:00:00.000Z_nope')).toBeNull();
        expect(
          decodeReviewedTopicAnalysisCursor('garbage_00000000-0000-0000-0000-000000000000'),
        ).toBeNull();
      });
    });
  });
});
