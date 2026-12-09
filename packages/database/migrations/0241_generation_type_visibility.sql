-- generations.type / generations.visibility: denormalized copies of the owning topic's fields, so
-- per-type counts of a space are one single-table GROUP BY instead of a three-table join.
--
-- Both columns are nullable with no default: a metadata-only change, no table rewrite. Existing
-- rows are filled by scripts/backfillGenerationTopicFields (dry-run by default, batched, rerunnable).
--
-- Large deployments: create the two indexes by hand with CONCURRENTLY before deploying (see the
-- PR description); the statements below are then no-ops.
ALTER TABLE "generations" ADD COLUMN IF NOT EXISTS "type" varchar(32);--> statement-breakpoint
ALTER TABLE "generations" ADD COLUMN IF NOT EXISTS "visibility" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "generations_personal_type_idx" ON "generations" USING btree ("user_id","type") WHERE "generations"."workspace_id" IS NULL AND "generations"."is_deleted" IS NOT TRUE;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "generations_workspace_type_idx" ON "generations" USING btree ("workspace_id","type","visibility","user_id") WHERE "generations"."workspace_id" IS NOT NULL AND "generations"."is_deleted" IS NOT TRUE;
