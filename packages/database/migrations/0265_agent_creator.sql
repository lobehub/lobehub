ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "created_by_agent_id" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "created_by_operation_id" text;