ALTER TABLE "device_exec_grants" ALTER COLUMN "granted_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "requested_command" text;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN IF NOT EXISTS "request_context" jsonb;