/**
 * Fill in `documents.created_by_agent_id` for documents agents made before the
 * column was written, from the Work each run registered for them. The rule lives
 * in `DocumentCreatorBackfillRepository`. A document whose Work, run or agent is
 * gone keeps counting as its owner's.
 *
 * Idempotent: writes only that column, and only while it is still null.
 * Dry-run by default (reports what would be written); pass --apply to write.
 * Resume an interrupted run from the last printed cursor with --after=<work id>.
 *
 * Run after the code that records the agent is deployed.
 *
 *   bunx tsx scripts/backfillDocumentCreators/index.ts
 *   bunx tsx scripts/backfillDocumentCreators/index.ts --apply --batch-size=500
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { DocumentCreatorBackfillRepository } from '../../packages/database/src/repositories/documentCreatorBackfill';
import * as schema from '../../packages/database/src/schemas';
import type { LobeChatDatabase } from '../../packages/database/src/type';

const DEFAULT_BATCH_SIZE = 500;

const argValue = (name: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

const apply = process.argv.includes('--apply');
const batchSize = Number.parseInt(argValue('batch-size') ?? String(DEFAULT_BATCH_SIZE), 10);
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
  throw new Error('--batch-size must be an integer between 1 and 1000');
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required');

const run = async () => {
  const pool = new pg.Pool({ connectionString });
  // `LobeChatDatabase` is the app's node-postgres drizzle type; a pool-built instance
  // differs only in its client type parameter (as in backfillFileRefs).
  const db = drizzle(pool, { schema }) as unknown as LobeChatDatabase;
  const repo = new DocumentCreatorBackfillRepository(db);
  const startedAt = Date.now();
  let cursor = argValue('after') ?? '';
  let scanned = 0;
  let planned = 0;
  let written = 0;

  console.log(`--- backfillDocumentCreators ---`);
  console.log(`Mode: ${apply ? 'apply' : 'dry-run'} · DB: DATABASE_URL · batch ${batchSize}`);

  try {
    for (;;) {
      const batch = await repo.nextBatch(cursor, batchSize);
      if (batch.length === 0) break;

      const creators = await repo.plan(batch);
      if (apply) written += await repo.apply(creators);

      scanned += batch.length;
      planned += creators.length;
      cursor = batch.at(-1)!.workId;
      console.log(`cursor=${cursor} scanned=${scanned} documents=${planned}`);
    }
  } finally {
    await pool.end();
  }

  console.log(`Document Works scanned: ${scanned}`);
  console.log(`Documents to credit: ${planned}`);
  console.log(
    apply
      ? `Written: ${written} (skipped ${planned - written}: given an agent meanwhile)`
      : 'Dry run: nothing written. Rerun with --apply.',
  );
  console.log(`Elapsed: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
