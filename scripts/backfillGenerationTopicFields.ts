/**
 * Backfill `generations.type` / `generations.visibility` from the owning topic.
 *
 * Dry-run by default (reads only, reports how many rows would change); pass `--apply` to write.
 * Batched by id with a keyset cursor, one short transaction per batch, safe to rerun: only NULL
 * columns are filled, so a second run reports 0 candidates. Run it once after the migration and
 * again after the new code is fully deployed, to catch rows an old instance wrote in between.
 *
 *   DATABASE_URL=... bun scripts/backfillGenerationTopicFields.ts [--apply] [--batch-size=2000]
 */
import pg from 'pg';

const { Pool } = pg;

const DEFAULT_BATCH_SIZE = 2000;

const apply = process.argv.includes('--apply');
const batchSizeArg = process.argv.find((arg) => arg.startsWith('--batch-size='));
const batchSize = batchSizeArg
  ? Number.parseInt(batchSizeArg.slice('--batch-size='.length), 10)
  : DEFAULT_BATCH_SIZE;

if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
  throw new Error('--batch-size must be an integer between 1 and 10000');
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required');

const pool = new Pool({ connectionString });

const run = async () => {
  const startedAt = Date.now();
  let cursor = '';
  let candidates = 0;
  let updated = 0;

  while (true) {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '60s'");

      const idResult = await client.query<{ id: string }>(
        `
          SELECT id
          FROM generations
          WHERE (type IS NULL OR visibility IS NULL)
            AND id > $1
          ORDER BY id
          LIMIT $2
        `,
        [cursor, batchSize],
      );
      const ids = idResult.rows.map((row) => row.id);

      if (ids.length === 0) {
        await client.query('COMMIT');
        break;
      }

      if (apply) {
        const result = await client.query(
          `
            UPDATE generations AS g
            SET type = COALESCE(g.type, t.type),
                visibility = COALESCE(g.visibility, t.visibility)
            FROM generation_batches AS b
            INNER JOIN generation_topics AS t ON t.id = b.generation_topic_id
            WHERE g.id = ANY($1::text[])
              AND b.id = g.generation_batch_id
              AND (g.type IS NULL OR g.visibility IS NULL)
          `,
          [ids],
        );
        updated += result.rowCount ?? 0;
      }

      await client.query('COMMIT');

      candidates += ids.length;
      cursor = ids.at(-1)!;
      console.log(JSON.stringify({ apply, candidates, cursor, updated }));
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  console.log(
    JSON.stringify({
      apply,
      candidates,
      complete: true,
      elapsedSeconds: Math.round((Date.now() - startedAt) / 100) / 10,
      updated,
    }),
  );
};

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
