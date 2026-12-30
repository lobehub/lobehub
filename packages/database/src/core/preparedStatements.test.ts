// @vitest-environment node
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDatabaseUrl } from './getTestDB';
import { MAX_PREPARED_STATEMENTS, PreparedStatementClient } from './preparedStatements';

// Plan caching lives in a real Postgres backend; PGlite has no connections to test against.
describe.skipIf(process.env.TEST_SERVER_DB !== '1')('PreparedStatementClient', () => {
  let connectionString: string;
  let admin: Pool;
  let pool: Pool;

  const READ = { text: 'SELECT id, value FROM prepared_probe WHERE "id" = $1' };
  const read = async (id: number) => (await pool.query(READ, [id])).rows;
  const prepared = async () => {
    // A plain string is not a query config, so the inspection itself is never prepared.
    const { rows } = await pool.query('SELECT statement FROM pg_prepared_statements');
    return rows.map((row) => row.statement as string);
  };

  beforeAll(async () => {
    connectionString = await getTestDatabaseUrl();
    admin = new Pool({ connectionString, max: 1 });
  });

  beforeEach(async () => {
    await admin.query('DROP TABLE IF EXISTS prepared_probe');
    await admin.query('CREATE TABLE prepared_probe (id int PRIMARY KEY, value int)');
    await admin.query('INSERT INTO prepared_probe VALUES (1, 10), (2, 20)');
    pool = new Pool({ Client: PreparedStatementClient, connectionString, max: 1 });
  });

  afterEach(async () => {
    await pool.end();
  });

  afterAll(async () => {
    await admin.query('DROP TABLE IF EXISTS prepared_probe');
    await admin.end();
  });

  it('prepares a repeated read once and keeps reading current rows', async () => {
    // Past the five executions after which Postgres considers a generic plan.
    for (let i = 0; i < 8; i++) expect(await read(1)).toEqual([{ id: 1, value: 10 }]);
    expect(await prepared()).toEqual([READ.text]);

    await admin.query('UPDATE prepared_probe SET value = 11 WHERE id = 1');
    await admin.query('DELETE FROM prepared_probe WHERE id = 2');
    expect(await read(1)).toEqual([{ id: 1, value: 11 }]);
    expect(await read(2)).toEqual([]);
  });

  it('answers with the new type after a migration changes a selected column', async () => {
    await read(1);
    expect(await prepared()).toEqual([READ.text]);
    await admin.query('ALTER TABLE prepared_probe ALTER COLUMN value TYPE text');

    expect(await read(1)).toEqual([{ id: 1, value: '10' }]);
    expect(await read(2)).toEqual([{ id: 2, value: '20' }]);
  });

  it('reports the stale plan inside a transaction, then works on the same connection', async () => {
    await read(1);
    expect(await prepared()).toEqual([READ.text]);
    await admin.query('ALTER TABLE prepared_probe ALTER COLUMN value TYPE text');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await expect(client.query(READ, [1])).rejects.toMatchObject({ code: '0A000' });
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      expect((await client.query(READ, [1])).rows).toEqual([{ id: 1, value: '10' }]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  it('recovers when the server-side statement is gone', async () => {
    const client = await pool.connect();
    try {
      await client.query(READ, [1]);
      await client.query('DEALLOCATE ALL');
      expect((await client.query(READ, [2])).rows).toEqual([{ id: 2, value: 20 }]);
      expect((await client.query(READ, [1])).rows).toEqual([{ id: 1, value: 10 }]);
    } finally {
      client.release();
    }
  });

  it('follows search_path, so equal SQL reads the table of the current schema', async () => {
    const client = await pool.connect();
    try {
      await admin.query('CREATE SCHEMA IF NOT EXISTS prepared_other');
      await admin.query('CREATE TABLE prepared_other.prepared_probe (id int, value int)');
      await admin.query('INSERT INTO prepared_other.prepared_probe VALUES (1, 99)');

      expect((await client.query(READ, [1])).rows).toEqual([{ id: 1, value: 10 }]);
      await client.query('SET search_path = prepared_other');
      expect((await client.query(READ, [1])).rows).toEqual([{ id: 1, value: 99 }]);
      await client.query('RESET search_path');
      expect((await client.query(READ, [1])).rows).toEqual([{ id: 1, value: 10 }]);
    } finally {
      client.release();
      await admin.query('DROP SCHEMA prepared_other CASCADE');
    }
  });

  it.each([
    ['writes', 'UPDATE prepared_probe SET value = $1 WHERE "id" = $2', [12, 1]],
    [
      'writes inside WITH',
      'WITH u AS (UPDATE prepared_probe SET value = $1 WHERE "id" = $2 RETURNING id) SELECT * FROM u',
      [12, 1],
    ],
    ['locking reads', 'SELECT id FROM prepared_probe WHERE "id" = $1 FOR UPDATE', [1]],
    ['vector search', 'SELECT id FROM prepared_probe WHERE "id" = $1 /* <=> */', [1]],
    ['full-text search', 'SELECT id FROM prepared_probe WHERE "id" = $1 /* @@@ */', [1]],
    ['reads that are not by key', 'SELECT count(*) FROM prepared_probe WHERE value > $1', [0]],
  ])('does not prepare %s', async (_, text, values) => {
    await pool.query({ text }, values);
    expect(await prepared()).toEqual([]);
  });

  it('stops preparing at the limit and still answers', async () => {
    for (let i = 0; i < MAX_PREPARED_STATEMENTS + 5; i++) {
      const { rows } = await pool.query(
        { text: `SELECT value AS v${i} FROM prepared_probe WHERE "id" = $1` },
        [1],
      );
      expect(rows).toEqual([{ [`v${i}`]: 10 }]);
    }
    expect(await prepared()).toHaveLength(MAX_PREPARED_STATEMENTS);
  });

  it('passes query errors through unchanged', async () => {
    await expect(pool.query({ text: 'SELECT missing FROM prepared_probe' })).rejects.toMatchObject({
      code: '42703',
    });
    expect(await read(1)).toEqual([{ id: 1, value: 10 }]);
  });
});
