CREATE TABLE IF NOT EXISTS "channel_credential_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grantor_id" text NOT NULL,
	"workspace_id" text,
	"agent_id" text NOT NULL,
	"key" text NOT NULL,
	"credential_id" integer NOT NULL,
	"scope" text NOT NULL,
	"channel_id" text,
	"thread_id" text,
	"source_message_id" uuid,
	"requester_id" text,
	"continue_message_id" uuid,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"last_used_at" timestamp with time zone,
	"last_used_by" text,
	"last_operation_id" text,
	"use_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_credential_grants_agent_scope_check" CHECK ("channel_credential_grants"."scope" <> 'agent' OR ("channel_credential_grants"."channel_id" IS NULL AND "channel_credential_grants"."thread_id" IS NULL)),
	CONSTRAINT "channel_credential_grants_channel_scope_check" CHECK ("channel_credential_grants"."scope" NOT IN ('channel', 'thread') OR "channel_credential_grants"."channel_id" IS NOT NULL),
	CONSTRAINT "channel_credential_grants_thread_scope_check" CHECK ("channel_credential_grants"."scope" <> 'thread' OR "channel_credential_grants"."thread_id" IS NOT NULL),
	CONSTRAINT "channel_credential_grants_once_expiry_check" CHECK ("channel_credential_grants"."scope" <> 'once' OR "channel_credential_grants"."expires_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "channel_credential_grants" DROP CONSTRAINT IF EXISTS "channel_credential_grants_grantor_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "channel_credential_grants" ADD CONSTRAINT "channel_credential_grants_grantor_id_users_id_fk" FOREIGN KEY ("grantor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_credential_grants" DROP CONSTRAINT IF EXISTS "channel_credential_grants_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "channel_credential_grants" ADD CONSTRAINT "channel_credential_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_credential_grants" DROP CONSTRAINT IF EXISTS "channel_credential_grants_agent_id_agents_id_fk";--> statement-breakpoint
ALTER TABLE "channel_credential_grants" ADD CONSTRAINT "channel_credential_grants_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_credential_grants" DROP CONSTRAINT IF EXISTS "channel_credential_grants_channel_id_channels_id_fk";--> statement-breakpoint
ALTER TABLE "channel_credential_grants" ADD CONSTRAINT "channel_credential_grants_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_credential_grants" DROP CONSTRAINT IF EXISTS "channel_credential_grants_requester_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "channel_credential_grants" ADD CONSTRAINT "channel_credential_grants_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_credential_grants" DROP CONSTRAINT IF EXISTS "channel_credential_grants_last_used_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "channel_credential_grants" ADD CONSTRAINT "channel_credential_grants_last_used_by_users_id_fk" FOREIGN KEY ("last_used_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_credential_grants" DROP CONSTRAINT IF EXISTS "channel_credential_grants_thread_fk";--> statement-breakpoint
ALTER TABLE "channel_credential_grants" ADD CONSTRAINT "channel_credential_grants_thread_fk" FOREIGN KEY ("channel_id","thread_id") REFERENCES "public"."channel_threads"("channel_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "channel_credential_grants_live_scope_unique" ON "channel_credential_grants" USING btree ("grantor_id","agent_id","key","scope",coalesce("channel_id", ''),coalesce("thread_id", '')) WHERE "channel_credential_grants"."revoked_at" IS NULL AND "channel_credential_grants"."scope" <> 'once';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_credential_grants_grantor_created_idx" ON "channel_credential_grants" USING btree ("grantor_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_credential_grants_grantor_credential_idx" ON "channel_credential_grants" USING btree ("grantor_id","credential_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_credential_grants_agent_key_idx" ON "channel_credential_grants" USING btree ("agent_id","key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_credential_grants_channel_thread_idx" ON "channel_credential_grants" USING btree ("channel_id","thread_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_credential_grants_source_message_idx" ON "channel_credential_grants" USING btree ("source_message_id");