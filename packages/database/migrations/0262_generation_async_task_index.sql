-- Deleting an async task makes Postgres look up the generations that reference it, once per deleted
-- row. Every parsed file has two tasks, so deleting a knowledge base of 100 files scanned the whole
-- generations table 200 times.
-- Create it on production with CREATE INDEX CONCURRENTLY before this migration ships, so this
-- no-ops there: drizzle runs a migration inside a transaction, where CONCURRENTLY is not allowed
-- and a plain CREATE INDEX would block writes to the table for the whole build.
CREATE INDEX IF NOT EXISTS "generations_async_task_id_idx" ON "generations" USING btree ("async_task_id") WHERE "generations"."async_task_id" is not null;
