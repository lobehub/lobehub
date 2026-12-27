-- An owner's tool calls that name a file. The check for files nothing uses any more otherwise reads
-- the whole `state` (full tool outputs, mostly TOASTed) of every tool call the owner ever made.
-- Create them on production with CREATE INDEX CONCURRENTLY before this migration ships, so this
-- no-ops there: drizzle runs a migration inside a transaction, where CONCURRENTLY is not allowed
-- and a plain CREATE INDEX would block writes to message_plugins for the whole build. If a
-- concurrent build fails, drop the INVALID index it leaves before retrying: IF NOT EXISTS skips it.
-- Small databases (self-hosted, preview, tests) just build them here.
CREATE INDEX IF NOT EXISTS "message_plugins_user_id_with_files_idx" ON "message_plugins" USING btree ("user_id") WHERE "message_plugins"."state" ? 'images' OR "message_plugins"."state" ? 'fileId';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_plugins_workspace_id_with_files_idx" ON "message_plugins" USING btree ("workspace_id") WHERE "message_plugins"."state" ? 'images' OR "message_plugins"."state" ? 'fileId';
