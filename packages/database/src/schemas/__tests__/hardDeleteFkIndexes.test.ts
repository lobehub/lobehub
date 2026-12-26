// @vitest-environment node
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';

const serverDB = await getTestDB();

/**
 * Tables a recycle-bin purge hard-deletes rows from, directly or through its
 * cascade (an agent takes its topics, a topic its threads and messages).
 */
const PURGED_TABLES = ['agents', 'topics', 'threads', 'messages', 'message_groups', 'tasks'];

/**
 * Tables that deleting a file, or a knowledge base with its files, hard-deletes
 * rows from: two async tasks per parsed file, and all of its chunks.
 */
const FILE_DELETE_TABLES = ['files', 'chunks', 'async_tasks', 'global_files', 'knowledge_bases'];

describe('hard-delete foreign keys', () => {
  // Deleting a row makes Postgres find every row that references it, once per
  // deleted row. Without an index led by the referencing columns that lookup is
  // a full scan, and a purged agent repeats it for every topic it cascades to:
  // with one unindexed column on a large table, emptying the bin ran into the
  // function time limit and rolled back.
  it.each([
    ['recycle-bin purge', PURGED_TABLES],
    ['file and knowledge base delete', FILE_DELETE_TABLES],
  ])('indexes the referencing columns of every foreign key: %s', async (_, tables) => {
    const result = await serverDB.execute<{ fk: string }>(sql`
      SELECT c.conrelid::regclass::text || '(' || (
        SELECT string_agg(a.attname, ', ' ORDER BY k.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      ) || ') -> ' || c.confrelid::regclass::text AS fk
      FROM pg_constraint c
      WHERE c.contype = 'f'
        AND c.confrelid::regclass::text IN (${sql.join(
          tables.map((table) => sql`${table}`),
          sql`, `,
        )})
        AND NOT EXISTS (
          SELECT 1 FROM pg_index i
          WHERE i.indrelid = c.conrelid
            AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey
            AND c.conkey @> (i.indkey::int2[])[0:cardinality(c.conkey) - 1]
            -- A partial index only serves the lookup when its predicate follows
            -- from "col = $1": none, or the leading column being non-null.
            AND (
              i.indpred IS NULL
              OR pg_get_expr(i.indpred, i.indrelid) = '(' || (
                SELECT quote_ident(a.attname) FROM pg_attribute a
                WHERE a.attrelid = c.conrelid AND a.attnum = (i.indkey::int2[])[0]
              ) || ' IS NOT NULL)'
            )
        )
      ORDER BY 1
    `);

    expect(result.rows.map((row) => row.fk)).toEqual([]);
  });
});
