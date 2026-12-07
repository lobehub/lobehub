/**
 * Moves the two legacy skill stores in `documents` into the skill registry
 * (`agent_skills` + `agent_skill_versions`):
 *
 * - agent-documents: Agent Signal's skill bundles (`skills/bundle`, source
 *   `agent-signal:skill-management`) bound to an agent become that agent's own
 *   skills, `agent-skills:<name>`. Deleted bindings are not moved.
 * - user-skills: the user skill library (source `user-skills`) becomes private
 *   library skills, `user-skills:<name>`, every version carried over.
 *
 * Writes go through `SkillRegistryService` / `AgentSkillRegistryModel`
 * (`apps/server/src/services/skillRegistry/backfill`), so packages are zipped
 * and stored like any other registry write: it needs the server's object
 * storage env (S3_*) as well as DATABASE_URL. The legacy documents are not
 * changed or deleted.
 *
 * Dry-run by default (prints what it would move); pass --execute to write.
 * Idempotent and resumable: each version records its source document, and a
 * skill already moved is skipped. One JSON line per event and per batch.
 *
 *   bunx tsx scripts/backfillSkillRegistry/index.ts
 *   bunx tsx scripts/backfillSkillRegistry/index.ts --execute [--batch-size=100]
 *     [--limit=N] [--only=agent-documents|user-skills]
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import {
  backfillSkillRegistry,
  SKILL_BACKFILL_STORES,
  type SkillBackfillStore,
} from '../../apps/server/src/services/skillRegistry/backfill';
import * as schema from '../../packages/database/src/schemas';
import type { LobeChatDatabase } from '../../packages/database/src/type';

const intArg = (name: string, fallback: number | undefined, max: number) => {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!arg) return fallback;
  const value = Number.parseInt(arg.slice(name.length + 3), 10);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error(`--${name} must be an integer between 1 and ${max}`);
  return value;
};

const main = async () => {
  const args = new Set(process.argv.slice(2));
  // `--apply` is what the repo's other backfills take.
  const execute = args.has('--execute') || args.has('--apply');
  const batchSize = intArg('batch-size', 100, 1000)!;
  const limit = intArg('limit', undefined, 1_000_000);
  const onlyArg = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length);
  if (onlyArg && !SKILL_BACKFILL_STORES.includes(onlyArg as SkillBackfillStore))
    throw new Error(`--only must be one of ${SKILL_BACKFILL_STORES.join(', ')}`);

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required');

  const pool = new pg.Pool({ connectionString });
  try {
    const db = drizzle(pool, { schema }) as unknown as LobeChatDatabase;
    const result = await backfillSkillRegistry(db, {
      batchSize,
      execute,
      limit,
      log: (line) => console.log(JSON.stringify(line)),
      stores: onlyArg ? [onlyArg as SkillBackfillStore] : undefined,
    });
    console.log(JSON.stringify({ complete: true, event: 'summary', execute, ...result }));
    if (Object.values(result).some((stats) => stats.failed > 0)) process.exitCode = 1;
  } finally {
    await pool.end();
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
