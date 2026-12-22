/**
 * Record owners (`files.owner_type` / `owner_id`) for files uploaded before
 * uploads named one. The rules live in `FileOwnerBackfillRepository`: a file's
 * `source`, else its earliest reference, and only on firm evidence; every other
 * file stays unset, which the app treats as library material, as it does today.
 *
 * Writes only those two columns, and only while `owner_type` is still null:
 * idempotent, and a file uploaded meanwhile keeps the owner it named.
 * Dry-run by default (reports what would be written); pass --apply to write.
 * Resume an interrupted run from the last printed cursor with --after=<file id>.
 *
 * Run after migration 0256 and after the owner-recording upload code is deployed.
 *
 *   bunx tsx scripts/backfillFileOwners/index.ts
 *   bunx tsx scripts/backfillFileOwners/index.ts --apply --batch-size=500
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { FileOwnerBackfillRepository } from '../../packages/database/src/repositories/fileOwnerBackfill';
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
  // differs only in its client type parameter (as in backfillProjectEnvironments).
  const db = drizzle(pool, { schema }) as unknown as LobeChatDatabase;
  const repo = new FileOwnerBackfillRepository(db);
  const startedAt = Date.now();
  const byType: Record<string, number> = {};
  let cursor = argValue('after') ?? '';
  let scanned = 0;
  let planned = 0;
  let written = 0;

  console.log(`--- backfillFileOwners ---`);
  console.log(`Mode: ${apply ? 'apply' : 'dry-run'} · DB: DATABASE_URL · batch ${batchSize}`);

  try {
    for (;;) {
      const batch = await repo.nextBatch(cursor, batchSize);
      if (batch.length === 0) break;

      const owners = await repo.plan(batch);
      for (const owner of owners) byType[owner.ownerType] = (byType[owner.ownerType] ?? 0) + 1;
      if (apply) written += await repo.apply(owners);

      scanned += batch.length;
      planned += owners.length;
      cursor = batch.at(-1)!.id;
      console.log(`cursor=${cursor} scanned=${scanned} owners=${planned}`);
    }
  } finally {
    await pool.end();
  }

  console.log(`Unowned files scanned: ${scanned}`);
  console.log(`Owners found: ${planned} ${JSON.stringify(byType)}`);
  console.log(
    apply
      ? `Written: ${written} (skipped ${planned - written}: given an owner meanwhile)`
      : 'Dry run: nothing written. Rerun with --apply.',
  );
  console.log(`Elapsed: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
