CREATE TABLE IF NOT EXISTS "agent_account_pool_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pool_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"user_id" text,
	"workspace_id" text,
	"priority" integer DEFAULT 0 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_account_pools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text,
	"workspace_id" text,
	"provider" text NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_account_pool_members" DROP CONSTRAINT IF EXISTS "agent_account_pool_members_pool_id_agent_account_pools_id_fk";--> statement-breakpoint
ALTER TABLE "agent_account_pool_members" ADD CONSTRAINT "agent_account_pool_members_pool_id_agent_account_pools_id_fk" FOREIGN KEY ("pool_id") REFERENCES "public"."agent_account_pools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_account_pool_members" DROP CONSTRAINT IF EXISTS "agent_account_pool_members_account_id_agent_provider_accounts_id_fk";--> statement-breakpoint
ALTER TABLE "agent_account_pool_members" ADD CONSTRAINT "agent_account_pool_members_account_id_agent_provider_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."agent_provider_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_account_pool_members" DROP CONSTRAINT IF EXISTS "agent_account_pool_members_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "agent_account_pool_members" ADD CONSTRAINT "agent_account_pool_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_account_pool_members" DROP CONSTRAINT IF EXISTS "agent_account_pool_members_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "agent_account_pool_members" ADD CONSTRAINT "agent_account_pool_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_account_pools" DROP CONSTRAINT IF EXISTS "agent_account_pools_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "agent_account_pools" ADD CONSTRAINT "agent_account_pools_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_account_pools" DROP CONSTRAINT IF EXISTS "agent_account_pools_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "agent_account_pools" ADD CONSTRAINT "agent_account_pools_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_account_pool_members_pool_account_unique" ON "agent_account_pool_members" USING btree ("pool_id","account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_account_pool_members_account_id_idx" ON "agent_account_pool_members" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_account_pool_members_user_id_idx" ON "agent_account_pool_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_account_pool_members_workspace_id_idx" ON "agent_account_pool_members" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_account_pools_user_id_idx" ON "agent_account_pools" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_account_pools_workspace_id_idx" ON "agent_account_pools" USING btree ("workspace_id");