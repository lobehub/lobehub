CREATE TABLE IF NOT EXISTS "device_exec_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"device_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"granted_by" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_by" text,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_device_id_devices_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_granted_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_exec_grants_active_unique" ON "device_exec_grants" USING btree ("workspace_id","device_id","subject_type","subject_id") WHERE "device_exec_grants"."status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_exec_grants_workspace_idx" ON "device_exec_grants" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_exec_grants_device_idx" ON "device_exec_grants" USING btree ("device_id");
