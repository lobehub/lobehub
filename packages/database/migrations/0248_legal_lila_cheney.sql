CREATE TABLE IF NOT EXISTS "live_surface_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"surface_id" text NOT NULL,
	"user_id" text NOT NULL,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"script_hash" text NOT NULL,
	"data_hash" text,
	"data_model" jsonb,
	"data_source_run_id" text,
	"unchanged" boolean DEFAULT false NOT NULL,
	"prev_run_id" text,
	"fallback" text,
	"duration_ms" integer,
	"logs" jsonb,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "live_surfaces" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text,
	"title" text NOT NULL,
	"fallback" text DEFAULT '' NOT NULL,
	"presentation" text,
	"operations" jsonb NOT NULL,
	"output_schema" jsonb NOT NULL,
	"sandbox" jsonb NOT NULL,
	"latest_ok_run_id" text,
	"latest_run_id" text,
	"work_id" text,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "live_surface_runs" ADD CONSTRAINT "live_surface_runs_surface_id_live_surfaces_id_fk" FOREIGN KEY ("surface_id") REFERENCES "public"."live_surfaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "live_surface_runs" ADD CONSTRAINT "live_surface_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "live_surfaces" ADD CONSTRAINT "live_surfaces_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "live_surfaces" ADD CONSTRAINT "live_surfaces_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "live_surface_runs_surface_created_idx" ON "live_surface_runs" USING btree ("surface_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "live_surface_runs_user_id_idx" ON "live_surface_runs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "live_surfaces_user_id_idx" ON "live_surfaces" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "live_surfaces_workspace_id_idx" ON "live_surfaces" USING btree ("workspace_id") WHERE "live_surfaces"."workspace_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "live_surfaces_updated_at_idx" ON "live_surfaces" USING btree ("updated_at");