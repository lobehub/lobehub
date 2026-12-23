-- Channel sync cursor: `channels.version` counts every change a member can see, and each changed
-- row records the value it took, so clients read the rows above their cursor instead of the whole
-- view. Existing rows keep 0 (no backfill): a client without a cursor reads a snapshot first.
--
-- Adding a column with a constant default is metadata-only on PostgreSQL 11+. The four tables were
-- under 35 MB each on cloud production (2026-12-05), so the indexes build inline.
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "version" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_members" ADD COLUMN IF NOT EXISTS "version" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_messages" ADD COLUMN IF NOT EXISTS "version" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_threads" ADD COLUMN IF NOT EXISTS "version" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "version" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_jobs_channel_version_idx" ON "channel_jobs" USING btree ("channel_id","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_members_channel_version_idx" ON "channel_members" USING btree ("channel_id","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_messages_channel_version_idx" ON "channel_messages" USING btree ("channel_id","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_threads_channel_version_idx" ON "channel_threads" USING btree ("channel_id","version");