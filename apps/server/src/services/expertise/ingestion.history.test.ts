// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agents,
  expertiseBindings,
  expertiseDomains,
  expertiseRuns,
  messages,
  topics,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { ExpertiseIngestionService } from './ingestion';
import * as modelConfig from './modelConfig';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'expertise-history-user';
const otherUserId = 'expertise-history-other-user';

const seed = async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(agents).values([
    { id: 'hist-agent', userId },
    { id: 'hist-other-agent', userId },
    { id: 'hist-foreign-agent', userId: otherUserId },
  ]);
  await serverDB.insert(topics).values([
    // Messages carry the agent explicitly.
    { agentId: 'hist-agent', id: 'topic-explicit', title: 'explicit', userId },
    // Legacy rows: only the topic knows which agent it belongs to.
    { agentId: 'hist-agent', id: 'topic-legacy', title: 'legacy', userId },
    // Another agent's topic — must not count.
    { agentId: 'hist-other-agent', id: 'topic-other', title: 'other', userId },
    // Same agent id, but a foreign user's data — must not count.
    { agentId: 'hist-agent', id: 'topic-foreign', title: 'foreign', userId: otherUserId },
    // Agent's topic with no messages at all — nothing to read, must not count.
    { agentId: 'hist-agent', id: 'topic-empty', title: 'empty', userId },
  ]);
  await serverDB.insert(messages).values([
    {
      agentId: 'hist-agent',
      content: 'a',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      id: 'msg-explicit-1',
      role: 'user',
      topicId: 'topic-explicit',
      userId,
    },
    {
      agentId: 'hist-agent',
      content: 'b',
      createdAt: new Date('2026-01-03T00:00:00Z'),
      id: 'msg-explicit-2',
      role: 'assistant',
      topicId: 'topic-explicit',
      userId,
    },
    {
      content: 'legacy',
      createdAt: new Date('2026-01-02T00:00:00Z'),
      id: 'msg-legacy-1',
      role: 'user',
      topicId: 'topic-legacy',
      userId,
    },
    {
      agentId: 'hist-other-agent',
      content: 'other',
      createdAt: new Date('2026-01-04T00:00:00Z'),
      id: 'msg-other-1',
      role: 'user',
      topicId: 'topic-other',
      userId,
    },
    {
      agentId: 'hist-agent',
      content: 'foreign',
      createdAt: new Date('2026-01-05T00:00:00Z'),
      id: 'msg-foreign-1',
      role: 'user',
      topicId: 'topic-foreign',
      userId: otherUserId,
    },
    // Topic-less message from the agent — cannot be warmed up from.
    {
      agentId: 'hist-agent',
      content: 'no topic',
      createdAt: new Date('2026-01-06T00:00:00Z'),
      id: 'msg-no-topic',
      role: 'user',
      userId,
    },
  ]);
};

describe('ExpertiseIngestionService historical topic resolution', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await seed();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await serverDB.delete(users);
  });

  it('counts topics reachable through either the message agent or the legacy topic agent', async () => {
    const service = new ExpertiseIngestionService(serverDB, userId);

    await expect(service.countHistoricalTopics('hist-agent')).resolves.toBe(2);
    await expect(service.countHistoricalTopics('hist-other-agent')).resolves.toBe(1);
    await expect(service.countHistoricalTopics('hist-foreign-agent')).resolves.toBe(0);
  });

  it('lists the same topics ordered by last activity with a stable cursor', async () => {
    const service = new ExpertiseIngestionService(serverDB, userId);

    const firstPage = await service.listHistoricalTopics('hist-agent', { limit: 1 });
    expect(firstPage.map((t) => t.topicId)).toEqual(['topic-legacy']);

    const secondPage = await service.listHistoricalTopics('hist-agent', {
      cursor: { lastActivityAt: firstPage[0].lastActivityAt!, topicId: firstPage[0].topicId },
      limit: 1,
    });
    expect(secondPage.map((t) => t.topicId)).toEqual(['topic-explicit']);

    const thirdPage = await service.listHistoricalTopics('hist-agent', {
      cursor: { lastActivityAt: secondPage[0].lastActivityAt!, topicId: secondPage[0].topicId },
      limit: 1,
    });
    expect(thirdPage).toEqual([]);
  });

  it('scopes workspace queries to workspace messages only', async () => {
    await serverDB
      .update(messages)
      .set({ workspaceId: null })
      .where(eq(messages.topicId, 'topic-explicit'));
    const service = new ExpertiseIngestionService(serverDB, userId, 'ws-that-has-nothing');

    await expect(service.countHistoricalTopics('hist-agent')).resolves.toBe(0);
  });

  // Agent-share visitor topics are stored under the creator's userId (billing
  // attribution) but carry a non-null senderId. They must never surface as
  // historical-backfill candidates, since that would feed self-learning/expertise
  // ingestion with a visitor's conversation instead of the creator's own activity.
  it('excludes agent-share visitor topics from historical topic candidates', async () => {
    await serverDB.insert(topics).values([
      // Reached through the message-agent arm.
      {
        agentId: 'hist-agent',
        id: 'topic-visitor-explicit',
        senderId: 'visitor-user-x',
        title: 'visitor explicit',
        userId,
      },
      // Reached through the legacy topic-agent arm.
      {
        agentId: 'hist-agent',
        id: 'topic-visitor-legacy',
        senderId: 'visitor-user-x',
        title: 'visitor legacy',
        userId,
      },
    ]);
    await serverDB.insert(messages).values([
      {
        agentId: 'hist-agent',
        content: 'visitor explicit',
        createdAt: new Date('2026-01-07T00:00:00Z'),
        id: 'msg-visitor-explicit',
        role: 'user',
        topicId: 'topic-visitor-explicit',
        userId,
      },
      {
        content: 'visitor legacy',
        createdAt: new Date('2026-01-08T00:00:00Z'),
        id: 'msg-visitor-legacy',
        role: 'user',
        topicId: 'topic-visitor-legacy',
        userId,
      },
    ]);

    const service = new ExpertiseIngestionService(serverDB, userId);

    // Still 2, not 4 — the two new visitor topics never qualify as candidates.
    await expect(service.countHistoricalTopics('hist-agent')).resolves.toBe(2);

    const listed = await service.listHistoricalTopics('hist-agent', { limit: 50 });
    expect(listed.map((t) => t.topicId)).not.toEqual(
      expect.arrayContaining(['topic-visitor-explicit', 'topic-visitor-legacy']),
    );
  });

  it('excludes Channel runs from both history query paths and explicit selections', async () => {
    await serverDB
      .update(topics)
      .set({ trigger: 'channel' })
      .where(eq(topics.agentId, 'hist-agent'));
    const service = new ExpertiseIngestionService(serverDB, userId);
    await expect(service.countHistoricalTopics('hist-agent')).resolves.toBe(0);
    await expect(
      service.resolveHistoricalTopicSelection('hist-agent', {
        topicIds: ['topic-explicit', 'topic-legacy'],
      }),
    ).resolves.toEqual([]);
  });

  it('skips Channel content when a previously queued ingestion names the topic directly', async () => {
    const resolveModel = vi
      .spyOn(modelConfig, 'resolveExpertiseModelConfig')
      .mockRejectedValue(new Error('Channel content reached model selection'));
    await serverDB
      .update(topics)
      .set({ trigger: 'channel' })
      .where(eq(topics.id, 'topic-explicit'));
    await serverDB.insert(expertiseDomains).values({
      anchorChosenAt: new Date(),
      domainFilter: 'filter',
      id: 'dom-channel',
      slug: 'dom-channel',
      title: 'Domain',
      userId,
    });
    await serverDB
      .insert(expertiseBindings)
      .values({ agentId: 'hist-agent', domainId: 'dom-channel' });
    const service = new ExpertiseIngestionService(serverDB, userId);
    await expect(service.ingestHistoricalTopic('hist-agent', 'topic-explicit')).resolves.toEqual({
      ingested: 0,
      reason: 'empty-context',
    });
    expect(resolveModel).not.toHaveBeenCalled();
  });

  it('lists topic summaries newest-first with pagination, title search, and reviewed status', async () => {
    await serverDB.insert(expertiseDomains).values([
      {
        anchorChosenAt: new Date(),
        domainFilter: 'filter a',
        id: 'dom-a',
        slug: 'dom-a',
        title: 'Domain A',
        userId,
      },
      {
        anchorChosenAt: new Date(),
        domainFilter: 'filter b',
        id: 'dom-b',
        slug: 'dom-b',
        title: 'Domain B',
        userId,
      },
    ]);
    await serverDB.insert(expertiseBindings).values([{ agentId: 'hist-agent', domainId: 'dom-a' }]);
    await serverDB.insert(expertiseRuns).values([
      {
        actorId: 'hist-agent',
        actorType: 'agent',
        domainId: 'dom-a',
        reflectionKey: 'topic:topic-explicit:historical-v1:topic-explicit',
        runIndex: 1,
        subjectId: 'topic-explicit',
        subjectType: 'topic',
        userId,
      },
    ]);

    const service = new ExpertiseIngestionService(serverDB, userId);

    const first = await service.listHistoricalTopicSummaries('hist-agent', { limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({
      messageCount: 2,
      reviewed: true,
      title: 'explicit',
      topicId: 'topic-explicit',
    });
    expect(first.nextCursor).toBeDefined();

    const second = await service.listHistoricalTopicSummaries('hist-agent', {
      cursor: {
        lastActivityAt: new Date(first.nextCursor!.lastActivityAt),
        topicId: first.nextCursor!.topicId,
      },
      limit: 1,
    });
    expect(second.items).toHaveLength(1);
    expect(second.items[0]).toMatchObject({
      messageCount: 1,
      reviewed: false,
      title: 'legacy',
      topicId: 'topic-legacy',
    });
    expect(second.nextCursor).toBeUndefined();

    // Binding a second domain with no run on topic-explicit clears its reviewed flag.
    await serverDB.insert(expertiseBindings).values([{ agentId: 'hist-agent', domainId: 'dom-b' }]);
    const afterNewDomain = await service.listHistoricalTopicSummaries('hist-agent', {
      search: 'EXP',
    });
    expect(afterNewDomain.items.map((t) => ({ id: t.topicId, reviewed: t.reviewed }))).toEqual([
      { id: 'topic-explicit', reviewed: false },
    ]);
  });

  it('resolves explicit topicIds and recent limit subsets in chronological order', async () => {
    await serverDB
      .insert(topics)
      .values([{ agentId: 'hist-agent', id: 'topic-newest', title: 'newest', userId }]);
    await serverDB.insert(messages).values([
      {
        agentId: 'hist-agent',
        content: 'newest',
        createdAt: new Date('2026-01-10T00:00:00Z'),
        id: 'msg-newest-1',
        role: 'user',
        topicId: 'topic-newest',
        userId,
      },
    ]);

    const service = new ExpertiseIngestionService(serverDB, userId);

    // Recent 2 picks topic-newest + topic-explicit, replayed oldest-to-newest.
    const recent = await service.resolveHistoricalTopicSelection('hist-agent', { limit: 2 });
    expect(recent.map((t) => t.topicId)).toEqual(['topic-explicit', 'topic-newest']);

    // Explicit topicIds ignores other agents / foreign users / duplicates and sorts chronologically.
    const picked = await service.resolveHistoricalTopicSelection('hist-agent', {
      topicIds: ['topic-newest', 'topic-other', 'topic-foreign', 'topic-legacy', 'topic-newest'],
    });
    expect(picked.map((t) => t.topicId)).toEqual(['topic-legacy', 'topic-newest']);
  });
});
