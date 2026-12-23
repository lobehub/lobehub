// @vitest-environment node
import { inArray, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, messages, topics, userMemories, users, workspaces } from '../../../schemas';
import { PgSearchFtsSearchBackend } from '../pgSearch';
import type { FtsSearchBackendItem } from '../types';

const db = await getTestDB();
const userId = 'pg-search-compat-user';
const otherUserId = 'pg-search-compat-other';
const agentId = 'pg-search-compat-agent';
const otherAgentId = 'pg-search-compat-other-agent';
const workspaceId = 'pg-search-compat-workspace';
const deletedAt = new Date('2026-01-01');

const getItemId = (item: FtsSearchBackendItem) => {
  if (!('id' in item)) throw new Error('Expected a topic or message hit');
  return item.id;
};

describe.skipIf(process.env.TEST_SERVER_DB !== '1')('pg_search scored scan compatibility', () => {
  const cleanup = async () => {
    await db.delete(users).where(inArray(users.id, [userId, otherUserId]));
  };

  beforeEach(async () => {
    await cleanup();
    await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
    await db.insert(workspaces).values({
      id: workspaceId,
      name: 'Search compatibility',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    await db.insert(agents).values([
      { id: agentId, userId },
      { id: otherAgentId, userId },
    ]);
    await db.insert(topics).values([
      { agentId, id: 'compat-null', title: 'Terraform', userId },
      { agentId, content: 'Terraform', id: 'compat-false', isDeleted: false, userId },
      { agentId, description: 'Terraform', id: 'compat-description', userId },
      { agentId, deletedAt, id: 'compat-trash', isDeleted: true, title: 'Terraform', userId },
      { agentId, id: 'compat-foreign', title: 'Terraform', userId: otherUserId },
      { agentId, id: 'compat-workspace', title: 'Terraform', userId, workspaceId },
      { agentId: otherAgentId, id: 'compat-other-agent', title: 'Terraform', userId },
      { agentId, id: 'compat-visitor', senderId: 'visitor', title: 'Terraform', userId },
    ]);
  });

  afterAll(cleanup);

  it('filters deleted hits before the candidate cutoff', async () => {
    const text = 'cutoffprobe';
    const liveId = 'compat-cutoff-live';
    // All 501 deleted hits must outrank the only live hit, beyond the 500-candidate floor.
    await db.insert(topics).values([
      {
        id: liveId,
        title: `A long introduction to ${text} and its practical applications`,
        userId,
      },
      ...Array.from({ length: 501 }, (_, index) => ({
        content: text,
        deletedAt,
        description: text,
        id: `compat-trash-${index}`,
        isDeleted: true,
        title: text,
        userId,
      })),
    ]);
    const response = await new PgSearchFtsSearchBackend(db, { userId }).search({
      entity: 'topics',
      filters: {},
      pagination: { limit: 1 },
      query: { text },
      scope: { userId },
    });

    expect(response.items.map(getItemId)).toEqual([liveId]);
    expect(response.candidates).toHaveLength(1);
    expect(response.candidates[0].score).toBeGreaterThan(0);
  });

  it('scores workspace topics without restricting results to their creator', async () => {
    await db.insert(topics).values({
      id: 'compat-workspace-other-creator',
      title: 'Terraform',
      userId: otherUserId,
      workspaceId,
    });
    const scope = { userId, workspaceId };
    const response = await new PgSearchFtsSearchBackend(db, scope).search({
      entity: 'topics',
      filters: {},
      pagination: { limit: 10 },
      query: { text: 'Terraform' },
      scope,
    });

    expect(response.items.map(getItemId).sort()).toEqual([
      'compat-workspace',
      'compat-workspace-other-creator',
    ]);
    for (const candidate of response.candidates) expect(candidate.score).toBeGreaterThan(0);
  });

  it('filters workspace memory hits by owner without changing their text scores', async () => {
    const text = 'Terraform';
    const base = { lastAccessedAt: new Date(), memoryLayer: 'context' as const, userId };
    await db.insert(userMemories).values([
      { ...base, id: 'compat-memory-title', title: text },
      { ...base, id: 'compat-memory-summary', summary: text },
      { ...base, id: 'compat-memory-foreign', title: text, userId: otherUserId },
    ]);

    const { rows: textScores } = await db.execute<{ id: string; score: number }>(sql`
      SELECT id, score FROM (
        SELECT id, user_id, paradedb.score(id) AS score
        FROM user_memories
        WHERE title @@@ ${text} OR summary @@@ ${text} OR details @@@ ${text}
        OFFSET 0
      ) AS hits
      WHERE user_id = ${userId}
      ORDER BY id
    `);
    const scope = { userId, workspaceId };
    const response = await new PgSearchFtsSearchBackend(db, scope).search({
      entity: 'userMemories',
      filters: {},
      pagination: { limit: 10 },
      query: { text },
      scope,
    });

    expect(textScores.map(({ id }) => id)).toEqual([
      'compat-memory-summary',
      'compat-memory-title',
    ]);
    expect(textScores.every(({ score }) => score > 0)).toBe(true);
    expect([...response.candidates].sort((a, b) => a.id.localeCompare(b.id))).toEqual(textScores);
  });

  it.each([undefined, agentId])('scores all topic fields with agent filter %s', async (filter) => {
    const response = await new PgSearchFtsSearchBackend(db, { userId }).search({
      entity: 'topics',
      filters: { agentId: filter },
      pagination: { limit: 10 },
      query: { text: 'Terraform' },
      scope: { userId },
    });

    expect(response.items.map(getItemId).sort()).toEqual(
      [
        'compat-null',
        'compat-false',
        'compat-description',
        ...(filter ? [] : ['compat-other-agent']),
      ].sort(),
    );
    expect(response.candidates).toHaveLength(response.items.length);
    // NULL scores on older pg_search releases must not silently flatten ranking.
    for (const candidate of response.candidates) expect(candidate.score).toBeGreaterThan(0);
  });

  it.each([undefined, agentId])(
    'scores messages and retains parent visibility with agent filter %s',
    async (filter) => {
      const base = { agentId, content: 'Terraform', role: 'user', userId };
      await db.insert(messages).values([
        { ...base, id: 'compat-msg-null' },
        { ...base, id: 'compat-msg-false', isDeleted: false, topicId: 'compat-null' },
        { ...base, deletedAt, id: 'compat-msg-trash', isDeleted: true },
        { ...base, id: 'compat-msg-foreign', userId: otherUserId },
        { ...base, id: 'compat-msg-workspace', workspaceId },
        { ...base, agentId: otherAgentId, id: 'compat-msg-other-agent' },
        { ...base, id: 'compat-msg-visitor', topicId: 'compat-visitor' },
        { ...base, id: 'compat-msg-trashed-parent', topicId: 'compat-trash' },
        { ...base, id: 'compat-msg-foreign-parent', topicId: 'compat-foreign' },
        { ...base, id: 'compat-msg-tool', role: 'tool' },
      ]);
      const response = await new PgSearchFtsSearchBackend(db, { userId }).search({
        entity: 'messages',
        filters: { agentId: filter },
        pagination: { limit: 10 },
        query: { text: 'Terraform' },
        scope: { userId },
      });

      expect(response.items.map(getItemId).sort()).toEqual(
        [
          'compat-msg-null',
          'compat-msg-false',
          ...(filter ? [] : ['compat-msg-other-agent']),
        ].sort(),
      );
      for (const candidate of response.candidates) expect(candidate.score).toBeGreaterThan(0);
    },
  );
});
