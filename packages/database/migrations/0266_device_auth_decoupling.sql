CREATE TABLE "device_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_uuid" uuid NOT NULL,
	"secret_hash" text NOT NULL,
	"label" text,
	"created_by" text,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_workspace_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_uuid" uuid NOT NULL,
	"workspace_id" text NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"granted_by" text NOT NULL,
	"display_name" text,
	"allowed_working_dirs" jsonb,
	"working_dirs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"legacy_device_id" varchar(64),
	"revision" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_member_grants" ADD COLUMN "device_uuid" uuid;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "owner_type" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "canonical_device_uuid" uuid;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD COLUMN "device_uuid" uuid;--> statement-breakpoint
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_device_uuid_devices_id_fk" FOREIGN KEY ("device_uuid") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_workspace_bindings" ADD CONSTRAINT "device_workspace_bindings_device_uuid_devices_id_fk" FOREIGN KEY ("device_uuid") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_workspace_bindings" ADD CONSTRAINT "device_workspace_bindings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_workspace_bindings" ADD CONSTRAINT "device_workspace_bindings_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_workspace_bindings" ADD CONSTRAINT "device_workspace_bindings_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_credentials_active_idx" ON "device_credentials" USING btree ("device_uuid") WHERE "device_credentials"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "device_ws_bindings_active_unique" ON "device_workspace_bindings" USING btree ("device_uuid","workspace_id") WHERE "device_workspace_bindings"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "device_ws_bindings_ws_lookup_idx" ON "device_workspace_bindings" USING btree ("workspace_id","visibility","granted_by") WHERE "device_workspace_bindings"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "device_ws_bindings_legacy_id_idx" ON "device_workspace_bindings" USING btree ("workspace_id","legacy_device_id") WHERE "device_workspace_bindings"."legacy_device_id" IS NOT NULL AND "device_workspace_bindings"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "device_ws_bindings_device_uuid_idx" ON "device_workspace_bindings" USING btree ("device_uuid") WHERE "device_workspace_bindings"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "channel_member_grants" ADD CONSTRAINT "channel_member_grants_device_uuid_devices_id_fk" FOREIGN KEY ("device_uuid") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_canonical_device_uuid_devices_id_fk" FOREIGN KEY ("canonical_device_uuid") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_exec_grants" ADD CONSTRAINT "device_exec_grants_device_uuid_devices_id_fk" FOREIGN KEY ("device_uuid") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_member_grants_device_uuid_idx" ON "channel_member_grants" USING btree ("device_uuid") WHERE "channel_member_grants"."device_uuid" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "devices_owner_idx" ON "devices" USING btree ("owner_type","owner_id") WHERE "devices"."canonical_device_uuid" IS NULL;--> statement-breakpoint
CREATE INDEX "device_exec_grants_device_uuid_idx" ON "device_exec_grants" USING btree ("workspace_id","device_uuid","grantee_id") WHERE "device_exec_grants"."revoked_at" IS NULL AND "device_exec_grants"."device_uuid" IS NOT NULL;
