// @vitest-environment node
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import journal from '../migrations/meta/_journal.json';

const migrationsFolder = path.join(__dirname, '../migrations');
const TAG = '0259_document_body_storage';

interface BodyColumnRow {
  column_name: string;
  data_type: string;
  is_nullable: 'NO' | 'YES';
  table_name: string;
}

const readBodyColumns = async (client: PGlite) =>
  (
    await client.query<BodyColumnRow>(
      `SELECT table_name, column_name, data_type, is_nullable
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('documents', 'document_histories')
         AND column_name IN ('body_key', 'body_bytes', 'editor_data')
       ORDER BY table_name, column_name`,
    )
  ).rows;

const readHistories = async (client: PGlite) =>
  (
    await client.query<{
      body_bytes: number | null;
      body_key: string | null;
      editor_data: unknown;
      id: string;
    }>('SELECT id, editor_data, body_key, body_bytes FROM document_histories ORDER BY id')
  ).rows;

describe('Document body storage columns', () => {
  const client = new PGlite({ extensions: { vector } });
  const db = drizzle({ client });
  let historicalFolder: string;

  beforeAll(async () => {
    historicalFolder = await mkdtemp(path.join(tmpdir(), 'lobe-document-body-storage-migration-'));
    await mkdir(path.join(historicalFolder, 'meta'));
    const last = journal.entries.findIndex(({ tag }) => tag === TAG);
    if (last < 0) throw new Error(`Migration ${TAG} is not in the journal`);
    const entries = journal.entries.slice(0, last);
    await Promise.all([
      writeFile(
        path.join(historicalFolder, 'meta/_journal.json'),
        JSON.stringify({ ...journal, entries }),
      ),
      ...entries.map(({ tag }) =>
        copyFile(
          path.join(migrationsFolder, `${tag}.sql`),
          path.join(historicalFolder, `${tag}.sql`),
        ),
      ),
    ]);
    await migrate(db, { migrationsFolder: historicalFolder });
    await client.query(`INSERT INTO users (id) VALUES ('user_body')`);
    await client.query(
      `INSERT INTO documents (id, content, file_type, total_char_count, total_line_count, source_type, source, user_id, editor_data)
       VALUES ('docs_old', 'old', 'custom/document', 3, 1, 'api', 'page', 'user_body', '{"root":{}}')`,
    );
    await client.query(
      `INSERT INTO document_histories (id, document_id, user_id, editor_data, save_source, saved_at)
       VALUES ('hist_old', 'docs_old', 'user_body', '{"root":{}}', 'manual', now())`,
    );
    await migrate(db, { migrationsFolder });
  }, 30_000);

  afterAll(async () => {
    await client.close();
    if (historicalFolder) await rm(historicalFolder, { force: true, recursive: true });
  });

  it('adds nullable body columns and lets history rows drop inline editor data', async () => {
    expect(await readBodyColumns(client)).toEqual([
      {
        column_name: 'body_bytes',
        data_type: 'integer',
        is_nullable: 'YES',
        table_name: 'document_histories',
      },
      {
        column_name: 'body_key',
        data_type: 'text',
        is_nullable: 'YES',
        table_name: 'document_histories',
      },
      {
        column_name: 'editor_data',
        data_type: 'jsonb',
        is_nullable: 'YES',
        table_name: 'document_histories',
      },
      {
        column_name: 'body_bytes',
        data_type: 'integer',
        is_nullable: 'YES',
        table_name: 'documents',
      },
      { column_name: 'body_key', data_type: 'text', is_nullable: 'YES', table_name: 'documents' },
      {
        column_name: 'editor_data',
        data_type: 'jsonb',
        is_nullable: 'YES',
        table_name: 'documents',
      },
    ]);
  });

  it('keeps existing rows inline without a backfill', async () => {
    expect(await readHistories(client)).toEqual([
      { body_bytes: null, body_key: null, editor_data: { root: {} }, id: 'hist_old' },
    ]);
    await client.query(
      `INSERT INTO document_histories (id, document_id, user_id, editor_data, body_key, body_bytes, save_source, saved_at)
       VALUES ('hist_s3', 'docs_old', 'user_body', NULL, 'documents/docs_old/k.json', 1048576, 'manual', now())`,
    );
    expect((await readHistories(client))[1]).toEqual({
      body_bytes: 1_048_576,
      body_key: 'documents/docs_old/k.json',
      editor_data: null,
      id: 'hist_s3',
    });
  });

  it('replays safely once the columns exist', async () => {
    const before = await readBodyColumns(client);
    const entry = journal.entries.find(({ tag }) => tag === TAG);
    const migration = readMigrationFiles({ migrationsFolder }).find(
      ({ folderMillis }) => folderMillis === entry?.when,
    );
    if (!migration) throw new Error('Document body storage migration not found');
    await db.transaction(async (tx) => {
      for (const statement of migration.sql) await tx.execute(statement);
    });
    expect(await readBodyColumns(client)).toEqual(before);
  });
});
