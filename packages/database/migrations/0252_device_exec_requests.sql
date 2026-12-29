ALTER TABLE "device_exec_grants" ALTER COLUMN "granted_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "requested_command" text;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "request_context" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_exec_grants_pending_unique" ON "device_exec_grants" USING btree ("workspace_id","device_id","grantee_id") WHERE "device_exec_grants"."status" = 'pending' AND "device_exec_grants"."revoked_at" IS NULL;