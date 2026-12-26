ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "ref_type" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN IF NOT EXISTS "ref_id" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_ref_type_ref_id_idx" ON "files" USING btree ("ref_type","ref_id");
