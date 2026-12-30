import type { ImportPgDataStructure } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import * as Schema from '../../../schemas';
import { DataImporterRepos } from '../index';

const clientDB = await getTestDB();

const userId = 'large-import-user-id';

const pgData = (data: Record<string, any[]>) =>
  ({ data, mode: 'pglite', schemaHash: 'test' }) as any as ImportPgDataStructure;

const makeTopics = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    createdAt: '2025-03-05T05:25:44.522Z',
    id: `tpc_large_${i}`,
    title: `topic ${i}`,
    updatedAt: '2025-03-05T05:25:44.522Z',
  }));

beforeEach(async () => {
  await clientDB.delete(Schema.users);
  await clientDB.insert(Schema.users).values({ id: userId });
});

afterEach(async () => {
  // Deleting tens of thousands of topics row by row (with their cascades) is very slow on PGlite
  await clientDB.execute(sql`TRUNCATE topics CASCADE`);
  await clientDB.delete(Schema.users);
}, 60_000);

// Insert rows the importer would treat as already imported (`client_id` = exported id) in one
// statement; going through the importer takes minutes on PGlite at these sizes.
const seedImportedTopics = (count: number) =>
  clientDB.execute(sql`
    INSERT INTO topics (id, title, user_id, client_id)
    SELECT 'tpc_seeded_' || g, 'topic ' || g, ${userId}, 'tpc_large_' || g
    FROM generate_series(0, ${count - 1}) AS g
  `);

describe('DataImporter with large tables', () => {
  // More ids than one statement can bind (65,535), so the existing-record lookup must be chunked.
  // Every row already exists, which also exercises the existing-record matching: that used to scan
  // every imported row per existing row (O(n²), minutes of blocked event loop at this size).
  it('skips a re-imported table with more rows than one IN (...) can bind', async () => {
    const ROWS = 70_000;
    const topics = makeTopics(ROWS);

    await seedImportedTopics(ROWS);

    const result = await new DataImporterRepos(clientDB, userId).importPgData(pgData({ topics }));

    expect(result.success).toBe(true);
    expect(result.results.topics).toMatchObject({ added: 0, errors: 0, skips: ROWS });
    expect(await clientDB.$count(Schema.topics, eq(Schema.topics.userId, userId))).toBe(ROWS);
  }, 120_000);

  // Also the guard against quadratic matching: with 30k existing rows the old per-row scans
  // (`find` / `some` over the whole table) take over a minute, the indexed lookups a few seconds.
  it('maps relations to existing rows found across several lookup chunks', async () => {
    const ROWS = 30_000;
    const topics = makeTopics(ROWS);

    await seedImportedTopics(ROWS);

    // Re-import the topics (all existing already) with messages that point at topics from every
    // lookup chunk: the messages must be linked to the already stored topics.
    const pickedTopics = [0, 4999, 5000, 9999, 10_000, 25_000, ROWS - 1].map((i) => topics[i]);
    const messages = pickedTopics.map((topic, i) => ({
      content: `message ${i}`,
      createdAt: '2025-03-05T05:25:44.522Z',
      id: `msg_large_${i}`,
      role: 'user',
      topicId: topic.id,
      updatedAt: '2025-03-05T05:25:44.522Z',
    }));

    const result = await new DataImporterRepos(clientDB, userId).importPgData(
      pgData({ messages, topics }),
    );

    expect(result.success).toBe(true);
    expect(result.results.topics).toMatchObject({ added: 0, errors: 0, skips: ROWS });
    expect(result.results.messages).toMatchObject({ added: messages.length, errors: 0 });

    const storedTopics = await clientDB.query.topics.findMany({
      columns: { clientId: true, id: true },
      where: eq(Schema.topics.userId, userId),
    });
    const topicIdByClientId = new Map(storedTopics.map((t) => [t.clientId, t.id]));

    const storedMessages = await clientDB.query.messages.findMany({
      columns: { clientId: true, topicId: true },
      where: eq(Schema.messages.userId, userId),
    });
    expect(storedMessages).toHaveLength(messages.length);

    for (const message of storedMessages) {
      const source = messages.find((m) => m.id === message.clientId)!;
      expect(message.topicId).toBe(topicIdByClientId.get(source.topicId));
      expect(message.topicId).not.toBeNull();
    }
  }, 30_000);
});
