// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { messages, threads, topics, users, userSettings } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { TopicSummaryModel } from '../topicSummary';

const db: LobeChatDatabase = await getTestDB();
const model = new TopicSummaryModel(db);
const userId = 'topic-summary-user';
const otherUserId = 'topic-summary-other';
// Never touched the setting — the feature is default-on, so this user is included.
const unsetUserId = 'topic-summary-unset';
const now = new Date('2026-07-31T12:00:00.000Z');
/** The microsecond text the queries read and compare. */
const iso = (at: Date | string) => new Date(at).toISOString().replace('Z', '000Z');

describe('TopicSummaryModel', () => {
  beforeEach(async () => {
    await db.delete(users);
    await db.insert(users).values([{ id: userId }, { id: otherUserId }, { id: unsetUserId }]);
    await db.insert(userSettings).values({
      id: userId,
      systemAgent: { topicAutoSummary: { enabled: true } },
    });
  });

  afterEach(async () => {
    await db.delete(users);
  });

  it('lists default-on, stale candidates inside the rolling lookback window and excludes explicit opt-outs', async () => {
    await db.insert(userSettings).values({
      id: otherUserId,
      systemAgent: { topicAutoSummary: { enabled: false } },
    });
    await db.insert(topics).values([
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'eligible', userId },
      { createdAt: new Date('2026-07-29T00:00:00Z'), id: 'too-old', userId },
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'disabled', userId: otherUserId },
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'unset', userId: unsetUserId },
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'active', status: 'running', userId },
    ]);
    await db.insert(messages).values([
      {
        content: 'a',
        id: 'm-eligible',
        role: 'user',
        topicId: 'eligible',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
      {
        content: 'b',
        id: 'm-old',
        role: 'user',
        topicId: 'too-old',
        updatedAt: new Date('2026-07-29T10:00:00Z'),
        userId,
      },
      {
        content: 'c',
        id: 'm-disabled',
        role: 'user',
        topicId: 'disabled',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId: otherUserId,
      },
      {
        content: 'c2',
        id: 'm-unset',
        role: 'user',
        topicId: 'unset',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId: unsetUserId,
      },
      {
        content: 'd',
        id: 'm-active',
        role: 'user',
        topicId: 'active',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
    ]);

    const result = await model.listCandidates({
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    });

    expect(result.map(({ id }) => id)).toEqual(['eligible', 'unset']);
  });

  it('reads the main conversation only, so thread messages neither date nor queue a topic', async () => {
    const mainAt = new Date('2026-07-31T10:00:00Z');
    const threadAt = new Date('2026-07-31T10:30:00Z');
    const createdAt = new Date('2026-07-31T00:00:00Z');
    await db.insert(topics).values([
      { createdAt, id: 'with-thread', userId },
      { createdAt, id: 'thread-only', userId },
    ]);
    await db.insert(threads).values([
      { id: 'thread-a', topicId: 'with-thread', type: 'isolation', userId },
      { id: 'thread-b', topicId: 'thread-only', type: 'isolation', userId },
    ]);
    const say = (id: string, topicId: string, updatedAt: Date, threadId?: string) => ({
      content: id,
      id,
      role: 'assistant',
      threadId,
      topicId,
      updatedAt,
      userId,
    });
    await db
      .insert(messages)
      .values([
        say('m-main', 'with-thread', mainAt),
        say('m-thread', 'with-thread', threadAt, 'thread-a'),
        say('m-thread-only', 'thread-only', threadAt, 'thread-b'),
      ]);
    const list = () =>
      model.listCandidates({
        idleBefore: new Date('2026-07-31T11:00:00Z'),
        limit: 20,
        topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
      });

    expect(await list()).toEqual([
      expect.objectContaining({ id: 'with-thread', lastMessageUpdatedAt: iso(mainAt) }),
    ]);

    // The newer thread message must not mark the main snapshot as stale either.
    expect(
      await model.updateSummaryIfCurrent({
        description: 'd',
        lastMessageId: 'm-main',
        lastMessageUpdatedAt: iso(mainAt),
        summary: 's',
        topicId: 'with-thread',
      }),
    ).toBe(true);
    expect(await list()).toEqual([]);
  });

  it('skips a topic whose watermark matches its latest message', async () => {
    const lastMessageUpdatedAt = new Date('2026-07-31T10:00:00Z');
    await db.insert(topics).values({
      createdAt: new Date('2026-07-31T00:00:00Z'),
      id: 'summarized',
      metadata: {
        autoSummary: {
          lastMessageId: 'm-summary',
          lastMessageUpdatedAt: lastMessageUpdatedAt.toISOString(),
          summarizedAt: now.toISOString(),
          version: 1,
        },
      },
      userId,
    });
    await db.insert(messages).values({
      content: 'done',
      id: 'm-summary',
      role: 'assistant',
      topicId: 'summarized',
      updatedAt: lastMessageUpdatedAt,
      userId,
    });

    const result = await model.listCandidates({
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    });

    expect(result).toEqual([]);
  });

  it('excludes hidden system topics from candidates, even when forced', async () => {
    const createdAt = new Date('2026-07-31T00:00:00Z');
    await db.insert(topics).values([
      { createdAt, id: 'chat', trigger: 'chat', userId },
      { createdAt, id: 'no-trigger', userId },
      { createdAt, id: 'signal', trigger: 'agent_signal', userId },
      { createdAt, id: 'onboarding', trigger: 'onboarding', userId },
    ]);
    await db.insert(messages).values(
      ['chat', 'no-trigger', 'signal', 'onboarding'].map((topicId) => ({
        content: topicId,
        id: `m-${topicId}`,
        role: 'user',
        topicId,
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      })),
    );
    const list = async (force: boolean) => {
      const rows = await model.listCandidates({
        force,
        idleBefore: new Date('2026-07-31T11:00:00Z'),
        limit: 20,
        topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
      });
      return rows.map(({ id }) => id);
    };

    expect(await list(false)).toEqual(['chat', 'no-trigger']);
    expect(await list(true)).toEqual(['chat', 'no-trigger']);
  });

  it('lists imported topics after every other one, across pages', async () => {
    const createdAt = new Date('2026-07-31T00:00:00Z');
    const imported = { importedFrom: 'codex-local' };
    const rows = [
      // Imported messages keep their old dates, so by date alone they would come first.
      { at: '2025-01-01T00:00:00Z', id: 'import-1', metadata: imported },
      { at: '2025-01-02T00:00:00Z', id: 'import-2', metadata: imported },
      { at: '2026-07-31T09:00:00Z', id: 'chat-1', metadata: { workingDirectory: '/repo' } },
      { at: '2026-07-31T10:00:00Z', id: 'chat-2', metadata: undefined },
    ];
    await db
      .insert(topics)
      .values(rows.map(({ id, metadata }) => ({ createdAt, id, metadata, userId })));
    await db.insert(messages).values(
      rows.map(({ at, id }) => ({
        content: id,
        id: `m-${id}`,
        role: 'user',
        topicId: id,
        updatedAt: new Date(at),
        userId,
      })),
    );

    const listed: string[] = [];
    let cursor: Awaited<ReturnType<typeof model.listCandidates>>[number] | undefined;
    for (let page = 0; page < 5; page++) {
      const [candidate] = await model.listCandidates({
        cursor,
        idleBefore: new Date('2026-07-31T11:00:00Z'),
        limit: 1,
        topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
      });
      if (!candidate) break;
      listed.push(candidate.id);
      cursor = candidate;
    }

    expect(listed).toEqual(['chat-1', 'chat-2', 'import-1', 'import-2']);
  });

  it('excludes share-visitor topics from candidates', async () => {
    // Visitor topics carry the creator's userId plus a non-null senderId so
    // they would otherwise satisfy the ownership predicate; the auto-summary
    // worker must never spend the creator's budget on them.
    await db.insert(users).values({ id: 'visitor-1' });
    await db.insert(topics).values([
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'creator-owned', userId },
      {
        createdAt: new Date('2026-07-31T00:00:00Z'),
        id: 'visitor-topic',
        senderId: 'visitor-1',
        userId,
      },
    ]);
    await db.insert(messages).values([
      {
        content: 'own',
        id: 'm-owned',
        role: 'user',
        topicId: 'creator-owned',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
      {
        content: 'visit',
        id: 'm-visitor',
        role: 'user',
        topicId: 'visitor-topic',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
    ]);

    const result = await model.listCandidates({
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    });

    expect(result.map(({ id }) => id)).toEqual(['creator-owned']);
  });

  it('refuses to write a summary onto a share-visitor topic', async () => {
    // The write fence guards direct callers that skipped listCandidates.
    await db.insert(users).values({ id: 'visitor-2' });
    await db.insert(topics).values({
      id: 'visitor-write',
      senderId: 'visitor-2',
      userId,
    });
    await db.insert(messages).values({
      content: 'answer',
      id: 'm-visitor-write',
      role: 'assistant',
      topicId: 'visitor-write',
      updatedAt: new Date('2026-07-31T10:00:00Z'),
      userId,
    });

    const updated = await model.updateSummaryIfCurrent({
      description: 'Should not land',
      lastMessageId: 'm-visitor-write',
      lastMessageUpdatedAt: iso('2026-07-31T10:00:00Z'),
      summary: 'Should not land',
      topicId: 'visitor-write',
    });
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'visitor-write'));

    expect(updated).toBe(false);
    expect(topic.description).toBeNull();
    expect(topic.historySummary).toBeNull();
  });

  it('excludes system-generated topics from candidates', async () => {
    await db.insert(topics).values([
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'regular', userId },
      {
        createdAt: new Date('2026-07-31T00:00:00Z'),
        id: 'evaluation',
        trigger: 'eval',
        userId,
      },
      {
        createdAt: new Date('2026-07-31T00:00:00Z'),
        id: 'channel-run',
        trigger: 'channel',
        userId,
      },
    ]);
    await db.insert(messages).values([
      {
        content: 'regular message',
        id: 'm-regular',
        role: 'user',
        topicId: 'regular',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
      {
        content: 'evaluation message',
        id: 'm-evaluation',
        role: 'user',
        topicId: 'evaluation',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
      {
        content: 'channel request',
        id: 'm-channel-run',
        role: 'user',
        topicId: 'channel-run',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
    ]);

    const result = await model.listCandidates({
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    });

    expect(result.map(({ id }) => id)).toEqual(['regular']);
  });

  it('does not overwrite the summary when a newer message arrives', async () => {
    await db.insert(topics).values({ id: 'racing', userId });
    await db.insert(messages).values([
      {
        content: 'old',
        id: 'm-old',
        role: 'user',
        topicId: 'racing',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
      {
        content: 'new',
        id: 'm-new',
        role: 'assistant',
        topicId: 'racing',
        updatedAt: new Date('2026-07-31T10:01:00Z'),
        userId,
      },
    ]);

    const updated = await model.updateSummaryIfCurrent({
      description: 'Old description',
      lastMessageId: 'm-old',
      lastMessageUpdatedAt: iso('2026-07-31T10:00:00Z'),
      summary: 'Old summary',
      topicId: 'racing',
    });
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'racing'));

    expect(updated).toBe(false);
    expect(topic.description).toBeNull();
    expect(topic.historySummary).toBeNull();
  });

  it('ignores newer ineligible messages when checking the write fence', async () => {
    await db.insert(topics).values({ id: 'tool-followup', userId });
    await db.insert(messages).values([
      {
        content: 'answer',
        id: 'm-answer',
        role: 'assistant',
        topicId: 'tool-followup',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
      {
        content: 'tool result',
        id: 'm-tool',
        role: 'tool',
        topicId: 'tool-followup',
        updatedAt: new Date('2026-07-31T10:01:00Z'),
        userId,
      },
    ]);

    const updated = await model.updateSummaryIfCurrent({
      description: 'Description',
      lastMessageId: 'm-answer',
      lastMessageUpdatedAt: iso('2026-07-31T10:00:00Z'),
      summary: 'Summary',
      topicId: 'tool-followup',
    });
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'tool-followup'));

    expect(updated).toBe(true);
    expect(topic.description).toBe('Description');
    expect(topic.historySummary).toBe('Summary');
  });

  it('skips topics and messages sitting in the recycle bin', async () => {
    const stamp = { deletedAt: new Date('2026-07-31T10:30:00Z'), isDeleted: true };
    await db.insert(topics).values([
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'trashed-topic', userId, ...stamp },
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'live-topic', userId },
    ]);
    await db.insert(messages).values([
      // a trashed topic never becomes a candidate, however fresh its messages
      {
        content: 'a',
        id: 'm-trashed-topic',
        role: 'user',
        topicId: 'trashed-topic',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
      },
      // a trashed message neither dates nor feeds a live topic's summary
      {
        content: 'live',
        id: 'm-live',
        role: 'user',
        topicId: 'live-topic',
        updatedAt: new Date('2026-07-31T09:00:00Z'),
        userId,
      },
      {
        content: 'gone',
        id: 'm-gone',
        role: 'assistant',
        topicId: 'live-topic',
        updatedAt: new Date('2026-07-31T10:00:00Z'),
        userId,
        ...stamp,
      },
    ]);

    const result = await model.listCandidates({
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    });

    expect(result).toEqual([
      expect.objectContaining({
        id: 'live-topic',
        lastMessageUpdatedAt: iso('2026-07-31T09:00:00Z'),
      }),
    ]);
  });

  it('does not commit a summary onto a topic that was trashed after it was selected', async () => {
    await db.insert(topics).values({ id: 'late-trash', userId });
    await db.insert(messages).values({
      content: 'hello',
      id: 'm-late',
      role: 'user',
      topicId: 'late-trash',
      updatedAt: new Date('2026-07-31T10:00:00Z'),
      userId,
    });
    await db
      .update(topics)
      .set({ deletedAt: new Date(), isDeleted: true })
      .where(eq(topics.id, 'late-trash'));

    const updated = await model.updateSummaryIfCurrent({
      description: 'Description',
      lastMessageId: 'm-late',
      lastMessageUpdatedAt: iso('2026-07-31T10:00:00Z'),
      summary: 'Summary',
      topicId: 'late-trash',
    });
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'late-trash'));

    expect(updated).toBe(false);
    expect(topic.historySummary).toBeNull();
  });

  it('pages with the id/time cursor and lets force re-read already-summarized topics', async () => {
    const first = new Date('2026-07-31T10:00:00Z');
    const second = new Date('2026-07-31T10:30:00Z');

    await db.insert(topics).values([
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'cursor-a', userId },
      { createdAt: new Date('2026-07-31T00:00:00Z'), id: 'cursor-b', userId },
      {
        createdAt: new Date('2026-07-31T00:00:00Z'),
        id: 'cursor-c',
        metadata: {
          autoSummary: {
            lastMessageId: 'm-cursor-c',
            lastMessageUpdatedAt: second.toISOString(),
            summarizedAt: now.toISOString(),
            version: 1,
          },
        },
        userId,
      },
    ]);
    await db.insert(messages).values([
      {
        content: 'a',
        id: 'm-cursor-a',
        role: 'user',
        topicId: 'cursor-a',
        updatedAt: first,
        userId,
      },
      {
        content: 'b',
        id: 'm-cursor-b',
        role: 'user',
        topicId: 'cursor-b',
        updatedAt: first,
        userId,
      },
      {
        content: 'c',
        id: 'm-cursor-c',
        role: 'user',
        topicId: 'cursor-c',
        updatedAt: second,
        userId,
      },
    ]);

    // The scheduled pass skips the topic whose watermark already matches its
    // latest message, so paging never re-summarizes the same turn twice.
    const scheduled = await model.listCandidates({
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    });
    expect(scheduled.map(({ id }) => id)).toEqual(['cursor-a', 'cursor-b']);

    // A forced sweep drops both gates, and the cursor resumes strictly after
    // `cursor-a` — same timestamp, greater id — then takes the newer topic.
    const forced = await model.listCandidates({
      cursor: { id: 'cursor-a', lastMessageUpdatedAt: iso(first) },
      force: true,
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    });
    expect(forced.map(({ id }) => id)).toEqual(['cursor-b', 'cursor-c']);
  });

  // `updated_at` defaults to `now()`, so a message never touched after its insert has microseconds.
  describe('microsecond timestamps', () => {
    const at = '2026-07-31T10:00:00.402483Z';
    const window = {
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    };
    const seed = async (id: string, updatedAt: string) => {
      await db.insert(topics).values({ createdAt: new Date('2026-07-31T00:00:00Z'), id, userId });
      await db.insert(messages).values({
        content: id,
        id: `m-${id}`,
        role: 'user',
        topicId: id,
        updatedAt: sql`${updatedAt}::timestamptz`,
        userId,
      });
    };
    const listIds = async () => (await model.listCandidates(window)).map(({ id }) => id);

    it('commits a summary and stops listing the topic', async () => {
      await seed('micro', at);
      const [candidate] = await model.listCandidates(window);
      expect(candidate.lastMessageUpdatedAt).toBe(at);

      const updated = await model.updateSummaryIfCurrent({
        description: 'd',
        lastMessageId: 'm-micro',
        lastMessageUpdatedAt: at,
        summary: 's',
        topicId: 'micro',
      });

      expect(updated).toBe(true);
      expect(await listIds()).toEqual([]);
    });

    it('records a settled failure and stops listing the topic', async () => {
      await seed('micro', at);

      const marked = await model.markSummaryFailed({
        lastMessageId: 'm-micro',
        lastMessageUpdatedAt: at,
        reason: 'ModelNotFound',
        topicId: 'micro',
      });

      expect(marked).toBe(true);
      expect(await listIds()).toEqual([]);
    });

    it('still rejects a snapshot overtaken within the same millisecond', async () => {
      await seed('micro', at);
      await db.insert(messages).values({
        content: 'later',
        id: 'm-a-later',
        role: 'assistant',
        topicId: 'micro',
        updatedAt: sql`'2026-07-31T10:00:00.402484Z'::timestamptz`,
        userId,
      });

      const updated = await model.updateSummaryIfCurrent({
        description: 'd',
        lastMessageId: 'm-micro',
        lastMessageUpdatedAt: at,
        summary: 's',
        topicId: 'micro',
      });

      expect(updated).toBe(false);
    });

    it('resumes after the cursor topic instead of listing it again', async () => {
      await seed('page-1', at);
      await seed('page-2', '2026-07-31T10:00:00.402999Z');
      const [last] = await model.listCandidates({ ...window, limit: 1 });

      const next = await model.listCandidates({
        ...window,
        cursor: { id: last.id, lastMessageUpdatedAt: last.lastMessageUpdatedAt },
      });

      expect(next.map(({ id }) => id)).toEqual(['page-2']);
    });
  });

  describe('markSummaryFailed', () => {
    const at = new Date('2026-07-31T10:00:00Z');
    const window = {
      idleBefore: new Date('2026-07-31T11:00:00Z'),
      limit: 20,
      topicCreatedAfter: new Date('2026-07-30T12:00:00Z'),
    };

    beforeEach(async () => {
      await db
        .insert(topics)
        .values({ createdAt: new Date('2026-07-31T00:00:00Z'), id: 'rejected', userId });
      await db.insert(messages).values({
        content: 'a',
        id: 'm-1',
        role: 'user',
        topicId: 'rejected',
        updatedAt: at,
        userId,
      });
    });

    it('keeps the topic out of dispatch until a new message arrives', async () => {
      expect(
        await model.markSummaryFailed({
          lastMessageId: 'm-1',
          lastMessageUpdatedAt: iso(at),
          reason: 'InvalidProviderAPIKey',
          topicId: 'rejected',
        }),
      ).toBe(true);

      expect((await model.listCandidates(window)).map((c) => c.id)).not.toContain('rejected');

      await db.insert(messages).values({
        content: 'b',
        id: 'm-2',
        role: 'user',
        topicId: 'rejected',
        updatedAt: new Date('2026-07-31T10:30:00Z'),
        userId,
      });
      expect((await model.listCandidates(window)).map((c) => c.id)).toContain('rejected');
    });

    it('records the failure without dropping an earlier summary marker', async () => {
      expect(
        await model.updateSummaryIfCurrent({
          description: 'd',
          lastMessageId: 'm-1',
          lastMessageUpdatedAt: iso(at),
          summary: 's',
          topicId: 'rejected',
        }),
      ).toBe(true);
      const [before] = await db
        .select({ metadata: topics.metadata, summary: topics.historySummary })
        .from(topics)
        .where(eq(topics.id, 'rejected'));
      await db.insert(messages).values({
        content: 'b',
        id: 'm-2',
        role: 'user',
        topicId: 'rejected',
        updatedAt: new Date('2026-07-31T10:30:00Z'),
        userId,
      });

      await model.markSummaryFailed({
        lastMessageId: 'm-2',
        lastMessageUpdatedAt: iso('2026-07-31T10:30:00Z'),
        reason: 'InsufficientQuota',
        topicId: 'rejected',
      });

      const [after] = await db
        .select({ metadata: topics.metadata, summary: topics.historySummary })
        .from(topics)
        .where(eq(topics.id, 'rejected'));
      expect(after.summary).toBe('s');
      expect(after.metadata?.autoSummary).toMatchObject({
        failureReason: 'InsufficientQuota',
        lastMessageId: 'm-2',
        lastMessageUpdatedAt: iso('2026-07-31T10:30:00Z'),
        summarizedAt: before.metadata?.autoSummary?.summarizedAt,
      });
      expect(after.metadata?.autoSummary?.failedAt).toEqual(expect.any(String));
    });

    it('leaves the topic updatedAt alone, for a failure and for a summary', async () => {
      const updatedAt = new Date('2026-07-31T10:00:00Z');
      const readUpdatedAt = async () => {
        const [row] = await db
          .select({ updatedAt: topics.updatedAt })
          .from(topics)
          .where(eq(topics.id, 'rejected'));
        return row.updatedAt;
      };
      await db.update(topics).set({ updatedAt }).where(eq(topics.id, 'rejected'));
      const snapshot = { lastMessageId: 'm-1', lastMessageUpdatedAt: iso(at), topicId: 'rejected' };

      expect(await model.markSummaryFailed({ ...snapshot, reason: 'ModelNotFound' })).toBe(true);
      expect(await readUpdatedAt()).toEqual(updatedAt);

      expect(
        await model.updateSummaryIfCurrent({ ...snapshot, description: 'd', summary: 's' }),
      ).toBe(true);
      expect(await readUpdatedAt()).toEqual(updatedAt);
    });

    it('clears the failure once a summary is written', async () => {
      await model.markSummaryFailed({
        lastMessageId: 'm-1',
        lastMessageUpdatedAt: iso(at),
        reason: 'ModelNotFound',
        topicId: 'rejected',
      });
      await model.updateSummaryIfCurrent({
        description: 'd',
        lastMessageId: 'm-1',
        lastMessageUpdatedAt: iso(at),
        summary: 's',
        topicId: 'rejected',
      });

      const [row] = await db
        .select({ metadata: topics.metadata })
        .from(topics)
        .where(eq(topics.id, 'rejected'));
      expect(row.metadata?.autoSummary?.failedAt).toBeUndefined();
      expect(row.metadata?.autoSummary?.summarizedAt).toEqual(expect.any(String));
    });

    it('never rewinds the watermark when a newer message already exists', async () => {
      await db.insert(messages).values({
        content: 'b',
        id: 'm-2',
        role: 'user',
        topicId: 'rejected',
        updatedAt: new Date('2026-07-31T10:30:00Z'),
        userId,
      });

      expect(
        await model.markSummaryFailed({
          lastMessageId: 'm-1',
          lastMessageUpdatedAt: iso(at),
          reason: 'InvalidProviderAPIKey',
          topicId: 'rejected',
        }),
      ).toBe(false);

      const [row] = await db
        .select({ metadata: topics.metadata })
        .from(topics)
        .where(eq(topics.id, 'rejected'));
      expect(row.metadata?.autoSummary).toBeUndefined();
    });

    describe('markSummaryRetry', () => {
      const snapshot = { lastMessageId: 'm-1', lastMessageUpdatedAt: iso(at), topicId: 'rejected' };
      const retry = (attemptCount: number, inMs: number) =>
        model.markSummaryRetry({
          ...snapshot,
          attemptCount,
          nextAttemptAt: new Date(Date.now() + inMs),
          reason: 'HTTP_502',
        });
      const listIds = async (force?: boolean) =>
        (await model.listCandidates({ ...window, force })).map(({ id }) => id);
      const readMarker = async () => {
        const [row] = await db
          .select({ metadata: topics.metadata })
          .from(topics)
          .where(eq(topics.id, 'rejected'));
        return row.metadata?.autoSummary;
      };

      it('hides the topic until the next attempt is due, without moving the watermark', async () => {
        expect(await retry(1, 60_000)).toBe(true);
        expect(await listIds()).toEqual([]);
        expect(await listIds(true)).toEqual(['rejected']);

        await retry(2, -1);
        expect(await listIds()).toEqual(['rejected']);
        const marker = await readMarker();
        expect(marker?.retry).toMatchObject({ attemptCount: 2, failureReason: 'HTTP_502' });
        expect(marker?.lastMessageUpdatedAt).toBeUndefined();
        expect(marker?.failedAt).toBeUndefined();
      });

      it('lists the topic at once when a new message arrives', async () => {
        await retry(1, 60_000);
        await db.insert(messages).values({
          content: 'b',
          id: 'm-2',
          role: 'user',
          topicId: 'rejected',
          updatedAt: new Date('2026-07-31T10:30:00Z'),
          userId,
        });
        expect(await listIds()).toEqual(['rejected']);
        // The failure belongs to messages that are no longer the latest.
        expect(await retry(2, 60_000)).toBe(false);
      });

      it('is replaced by a final failure, and that by a summary', async () => {
        await retry(2, 60_000);
        await model.markSummaryFailed({ ...snapshot, attemptCount: 3, reason: 'HTTP_502' });
        const failed = await readMarker();
        expect(failed).toMatchObject({ attemptCount: 3, failureReason: 'HTTP_502' });
        expect(failed).not.toHaveProperty('retry');

        // A later refusal says nothing about earlier attempts.
        await model.markSummaryFailed({ ...snapshot, reason: 'ModelNotFound' });
        expect(await readMarker()).not.toHaveProperty('attemptCount');

        await retry(1, 60_000);
        await model.updateSummaryIfCurrent({ ...snapshot, description: 'd', summary: 's' });
        expect(Object.keys((await readMarker())!).toSorted()).toEqual([
          'lastMessageId',
          'lastMessageUpdatedAt',
          'summarizedAt',
          'version',
        ]);
      });
    });

    it('leaves trashed topics alone', async () => {
      await db
        .update(topics)
        .set({ isDeleted: true, deletedAt: new Date() })
        .where(eq(topics.id, 'rejected'));

      expect(
        await model.markSummaryFailed({
          lastMessageId: 'm-1',
          lastMessageUpdatedAt: iso(at),
          reason: 'InvalidProviderAPIKey',
          topicId: 'rejected',
        }),
      ).toBe(false);
    });
  });

  it('replaces a summary of the same snapshot only when forced', async () => {
    await db.insert(topics).values({ id: 'force-summary', userId });
    await db.insert(messages).values({
      content: 'hi',
      id: 'm-force-summary',
      role: 'assistant',
      topicId: 'force-summary',
      updatedAt: new Date('2026-07-31T10:00:00Z'),
      userId,
    });
    const snapshot = {
      description: 'first',
      lastMessageId: 'm-force-summary',
      lastMessageUpdatedAt: iso('2026-07-31T10:00:00Z'),
      summary: 'first summary',
      topicId: 'force-summary',
    };

    expect(await model.updateSummaryIfCurrent(snapshot)).toBe(true);
    expect(
      await model.updateSummaryIfCurrent({ ...snapshot, description: 'second', summary: 'second' }),
    ).toBe(false);
    expect(
      await model.updateSummaryIfCurrent({
        ...snapshot,
        description: 'second',
        force: true,
        summary: 'second',
      }),
    ).toBe(true);

    const [topic] = await db.select().from(topics).where(eq(topics.id, 'force-summary'));
    expect(topic.description).toBe('second');
  });

});
