/**
 * Make existing builder conversations about a private agent or group visible to their author only.
 * New ones are written that way; the rule lives in `utils/builderTopicVisibility`. Conversations
 * that never recorded what they configured cannot be matched and keep following the builder agent.
 *
 * Idempotent: writes only `topics.visibility`, and only while it is still unset.
 * Dry-run by default (reports how many would be written); pass --apply to write.
 *
 * Run after the code that writes the visibility is deployed.
 *
 *   bunx tsx scripts/backfillPrivateBuilderTopics/index.ts
 *   bunx tsx scripts/backfillPrivateBuilderTopics/index.ts --apply --batch-size=500
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import * as schema from '../../packages/database/src/schemas';
import type { LobeChatDatabase } from '../../packages/database/src/type';
import {
  listUnstampedPrivateBuilderTopics,
  stampPrivateBuilderTopics,
} from '../../packages/database/src/utils/builderTopicVisibility';

const DEFAULT_BATCH_SIZE = 500;

const apply = process.argv.includes('--apply');
const batchArg = process.argv.find((arg) => arg.startsWith('--batch-size='));
const batchSize = Number(batchArg?.slice('--batch-size='.length) ?? DEFAULT_BATCH_SIZE);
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

  try {
    const ids = await listUnstampedPrivateBuilderTopics(db);
    console.log(`Mode: ${apply ? 'apply' : 'dry-run'} · ${ids.length} topics to make private`);
    if (!apply) return;

    let written = 0;
    for (let start = 0; start < ids.length; start += batchSize) {
      written += await stampPrivateBuilderTopics(db, { ids: ids.slice(start, start + batchSize) });
      console.log(`written ${written} / ${ids.length}`);
    }
  } finally {
    await pool.end();
  }
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
