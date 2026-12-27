DROP INDEX IF EXISTS "device_exec_grants_pending_unique";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "action" text DEFAULT 'exec' NOT NULL;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "working_directory" text;--> statement-breakpoint
-- Existing grants covered everything their grantee does, so they are filled with 'user'; rows written from here on default to the narrowest scope.
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "scope" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ALTER COLUMN "scope" SET DEFAULT 'once';--> statement-breakpoint
ALTER TABLE "device_exec_grants" ALTER COLUMN "status" SET DEFAULT 'pending';--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "agent_id" text;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "channel_id" text;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "operation_id" text;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "job_id" uuid;--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_agent_id_agents_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_channel_id_channels_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_job_id_channel_jobs_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_job_id_channel_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."channel_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_exec_grants_pending_run_unique" ON "device_exec_grants" USING btree ("workspace_id","device_id","grantee_id","action",coalesce("operation_id", ''),coalesce("job_id"::text, '')) WHERE "device_exec_grants"."status" = 'pending' AND "device_exec_grants"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_exec_grants_agent_id_idx" ON "device_exec_grants" USING btree ("agent_id") WHERE "device_exec_grants"."agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_exec_grants_channel_id_idx" ON "device_exec_grants" USING btree ("channel_id") WHERE "device_exec_grants"."channel_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_exec_grants_job_id_idx" ON "device_exec_grants" USING btree ("job_id") WHERE "device_exec_grants"."job_id" is not null;--> statement-breakpoint
COMMENT ON TABLE "device_exec_grants" IS 'What a device owner lets one other person do on it: run commands (action exec) or have an Agent run there in one directory (action run). Revoked by stamping revoked_at, never deleted, so the history stays auditable.';--> statement-breakpoint
COMMENT ON COLUMN "device_exec_grants"."action" IS 'exec = run commands (lh device exec); run = have an Agent run on the device in working_directory.';--> statement-breakpoint
COMMENT ON COLUMN "device_exec_grants"."scope" IS 'How far the approval reaches for grantee_id: once (exec: spent when last_used_at is set; run: job_id) | operation (exec only: operation_id) | channel (agent_id in channel_id) | agent (agent_id anywhere) | user (everything; grants from before scopes).';
