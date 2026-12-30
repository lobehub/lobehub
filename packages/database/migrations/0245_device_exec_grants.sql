CREATE TABLE IF NOT EXISTS "device_exec_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"device_id" varchar(64) NOT NULL,
	"grantee_id" text NOT NULL,
	"granted_by" text NOT NULL,
	"note" text,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"last_used_at" timestamp with time zone,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_grantee_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_grantee_id_users_id_fk" FOREIGN KEY ("grantee_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_granted_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_exec_grants" DROP CONSTRAINT IF EXISTS "device_exec_grants_revoked_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_exec_grants_lookup_idx" ON "device_exec_grants" USING btree ("workspace_id","device_id","grantee_id") WHERE "device_exec_grants"."revoked_at" IS NULL;--> statement-breakpoint
COMMENT ON TABLE "device_exec_grants" IS 'Members allowed to run commands (lh device exec) on a shared workspace device besides its enroller and workspace owners. Revoked by stamping revoked_at, never deleted, so the history stays auditable.';--> statement-breakpoint
COMMENT ON COLUMN "device_exec_grants"."note" IS 'Why the grant was given, written by the approver. Optional.';
