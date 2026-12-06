CREATE TABLE IF NOT EXISTS "agent_device_pool_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pool_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"user_id" text,
	"workspace_id" text,
	"priority" integer DEFAULT 0 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_device_pools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text,
	"workspace_id" text,
	"name" varchar(255) NOT NULL,
	"description" text,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_device_pool_members" DROP CONSTRAINT IF EXISTS "agent_device_pool_members_pool_id_agent_device_pools_id_fk";--> statement-breakpoint
ALTER TABLE "agent_device_pool_members" ADD CONSTRAINT "agent_device_pool_members_pool_id_agent_device_pools_id_fk" FOREIGN KEY ("pool_id") REFERENCES "public"."agent_device_pools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_device_pool_members" DROP CONSTRAINT IF EXISTS "agent_device_pool_members_device_id_devices_id_fk";--> statement-breakpoint
ALTER TABLE "agent_device_pool_members" ADD CONSTRAINT "agent_device_pool_members_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_device_pool_members" DROP CONSTRAINT IF EXISTS "agent_device_pool_members_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "agent_device_pool_members" ADD CONSTRAINT "agent_device_pool_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_device_pool_members" DROP CONSTRAINT IF EXISTS "agent_device_pool_members_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "agent_device_pool_members" ADD CONSTRAINT "agent_device_pool_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_device_pools" DROP CONSTRAINT IF EXISTS "agent_device_pools_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "agent_device_pools" ADD CONSTRAINT "agent_device_pools_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_device_pools" DROP CONSTRAINT IF EXISTS "agent_device_pools_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "agent_device_pools" ADD CONSTRAINT "agent_device_pools_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_device_pool_members_pool_device_unique" ON "agent_device_pool_members" USING btree ("pool_id","device_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_device_pool_members_device_id_idx" ON "agent_device_pool_members" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_device_pool_members_user_id_idx" ON "agent_device_pool_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_device_pool_members_workspace_id_idx" ON "agent_device_pool_members" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_device_pools_user_id_idx" ON "agent_device_pools" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_device_pools_workspace_id_idx" ON "agent_device_pools" USING btree ("workspace_id");