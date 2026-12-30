-- agent_skills (~106k rows, 136 MB heap in production) gets new partial
-- unique indexes. Build them CONCURRENTLY in the production SQL editor BEFORE
-- deploying (the column first: nullable, metadata-only), so the matching
-- statements below are no-ops and never block writes:
--
--   ALTER TABLE "agent_skills" ADD COLUMN IF NOT EXISTS "owner_agent_id" text;
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "agent_skills_user_id_name_unique" ON "agent_skills" USING btree ("user_id","name") WHERE "agent_skills"."workspace_id" IS NULL AND "agent_skills"."owner_agent_id" IS NULL;
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "agent_skills_workspace_id_name_unique" ON "agent_skills" USING btree ("workspace_id","name") WHERE "agent_skills"."workspace_id" IS NOT NULL AND "agent_skills"."owner_agent_id" IS NULL;
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "agent_skills_owner_agent_id_name_unique" ON "agent_skills" USING btree ("owner_agent_id","name") WHERE "agent_skills"."owner_agent_id" IS NOT NULL;
--
-- The old unique indexes are dropped only after the new ones exist.
--
-- The two foreign keys from agent_skills onto the hot `documents` / `agents`
-- tables are added NOT VALID: every existing row is NULL in those columns, so
-- there is nothing to validate, and skipping the scan keeps the SHARE ROW
-- EXCLUSIVE lock on `documents` / `agents` to an instant. New writes are still
-- checked. Optionally run `ALTER TABLE "agent_skills" VALIDATE CONSTRAINT ...`
-- after the deploy (it takes no write-blocking lock on the referenced tables).
--
-- lock_timeout bounds every lock wait: if a long transaction holds one of these
-- tables the migration fails fast and is retried instead of queueing writes.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_skill_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" text NOT NULL,
	"skill_id" text NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text,
	"version_policy" text DEFAULT 'latest' NOT NULL,
	"pinned_version" integer,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_skill_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"skill_id" text NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text,
	"version" integer NOT NULL,
	"content" text NOT NULL,
	"manifest" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resources" jsonb DEFAULT '{}'::jsonb,
	"zip_file_hash" varchar(64),
	"note" text,
	"origin" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN IF NOT EXISTS "latest_version" integer;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN IF NOT EXISTS "draft_document_id" varchar(255);--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN IF NOT EXISTS "forked_from" jsonb;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN IF NOT EXISTS "owner_agent_id" text;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN IF NOT EXISTS "visibility" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_skill_bindings" DROP CONSTRAINT IF EXISTS "agent_skill_bindings_agent_id_agents_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skill_bindings" ADD CONSTRAINT "agent_skill_bindings_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skill_bindings" DROP CONSTRAINT IF EXISTS "agent_skill_bindings_skill_id_agent_skills_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skill_bindings" ADD CONSTRAINT "agent_skill_bindings_skill_id_agent_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."agent_skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skill_bindings" DROP CONSTRAINT IF EXISTS "agent_skill_bindings_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skill_bindings" ADD CONSTRAINT "agent_skill_bindings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skill_bindings" DROP CONSTRAINT IF EXISTS "agent_skill_bindings_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skill_bindings" ADD CONSTRAINT "agent_skill_bindings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skill_versions" DROP CONSTRAINT IF EXISTS "agent_skill_versions_skill_id_agent_skills_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skill_versions" ADD CONSTRAINT "agent_skill_versions_skill_id_agent_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."agent_skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skill_versions" DROP CONSTRAINT IF EXISTS "agent_skill_versions_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skill_versions" ADD CONSTRAINT "agent_skill_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skill_versions" DROP CONSTRAINT IF EXISTS "agent_skill_versions_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skill_versions" ADD CONSTRAINT "agent_skill_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skill_versions" DROP CONSTRAINT IF EXISTS "agent_skill_versions_zip_file_hash_global_files_hash_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skill_versions" ADD CONSTRAINT "agent_skill_versions_zip_file_hash_global_files_hash_id_fk" FOREIGN KEY ("zip_file_hash") REFERENCES "public"."global_files"("hash_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_skill_bindings_agent_id_skill_id_unique" ON "agent_skill_bindings" USING btree ("agent_id","skill_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_skill_bindings_skill_id_idx" ON "agent_skill_bindings" USING btree ("skill_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_skill_bindings_user_id_idx" ON "agent_skill_bindings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_skill_bindings_workspace_id_idx" ON "agent_skill_bindings" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_skill_versions_skill_id_version_unique" ON "agent_skill_versions" USING btree ("skill_id","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_skill_versions_user_id_idx" ON "agent_skill_versions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_skill_versions_workspace_id_idx" ON "agent_skill_versions" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_skill_versions_zip_hash_idx" ON "agent_skill_versions" USING btree ("zip_file_hash");--> statement-breakpoint
ALTER TABLE "agent_skills" DROP CONSTRAINT IF EXISTS "agent_skills_draft_document_id_documents_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skills" ADD CONSTRAINT "agent_skills_draft_document_id_documents_id_fk" FOREIGN KEY ("draft_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_skills" DROP CONSTRAINT IF EXISTS "agent_skills_owner_agent_id_agents_id_fk";--> statement-breakpoint
ALTER TABLE "agent_skills" ADD CONSTRAINT "agent_skills_owner_agent_id_agents_id_fk" FOREIGN KEY ("owner_agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_skills_user_id_name_unique" ON "agent_skills" USING btree ("user_id","name") WHERE "agent_skills"."workspace_id" IS NULL AND "agent_skills"."owner_agent_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_skills_workspace_id_name_unique" ON "agent_skills" USING btree ("workspace_id","name") WHERE "agent_skills"."workspace_id" IS NOT NULL AND "agent_skills"."owner_agent_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_skills_owner_agent_id_name_unique" ON "agent_skills" USING btree ("owner_agent_id","name") WHERE "agent_skills"."owner_agent_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_skills_draft_document_id_idx" ON "agent_skills" USING btree ("draft_document_id");--> statement-breakpoint
DROP INDEX IF EXISTS "agent_skills_user_name_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "agent_skills_name_workspace_id_unique";
