CREATE TABLE IF NOT EXISTS "operation_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" text NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text,
	"agent_id" text,
	"topic_id" text,
	"taxonomy_version" text,
	"category" text,
	"secondary_category" text,
	"intent" text,
	"labels" jsonb,
	"model" text,
	"provider" text,
	"feedback_version" text,
	"target_message_id" text,
	"trigger_message_id" text,
	"result" text,
	"confidence" real,
	"reason" text,
	"evidence" jsonb,
	"fault" text,
	"metadata" jsonb,
	"review" jsonb,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "operation_analyses" DROP CONSTRAINT IF EXISTS "operation_analyses_operation_id_agent_operations_id_fk";--> statement-breakpoint
ALTER TABLE "operation_analyses" ADD CONSTRAINT "operation_analyses_operation_id_agent_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_analyses" DROP CONSTRAINT IF EXISTS "operation_analyses_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "operation_analyses" ADD CONSTRAINT "operation_analyses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_analyses" DROP CONSTRAINT IF EXISTS "operation_analyses_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "operation_analyses" ADD CONSTRAINT "operation_analyses_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_analyses" DROP CONSTRAINT IF EXISTS "operation_analyses_agent_id_agents_id_fk";--> statement-breakpoint
ALTER TABLE "operation_analyses" ADD CONSTRAINT "operation_analyses_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_analyses" DROP CONSTRAINT IF EXISTS "operation_analyses_topic_id_topics_id_fk";--> statement-breakpoint
ALTER TABLE "operation_analyses" ADD CONSTRAINT "operation_analyses_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "operation_analyses_operation_id_unique" ON "operation_analyses" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_analyses_agent_id_created_at_idx" ON "operation_analyses" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_analyses_topic_id_idx" ON "operation_analyses" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_analyses_user_id_created_at_idx" ON "operation_analyses" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_analyses_workspace_id_created_at_idx" ON "operation_analyses" USING btree ("workspace_id","created_at") WHERE "operation_analyses"."workspace_id" IS NOT NULL;