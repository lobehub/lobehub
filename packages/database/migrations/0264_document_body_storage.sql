ALTER TABLE "document_histories" ALTER COLUMN "editor_data" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "document_histories" ADD COLUMN IF NOT EXISTS "body_key" text;--> statement-breakpoint
ALTER TABLE "document_histories" ADD COLUMN IF NOT EXISTS "body_bytes" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "body_key" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "body_bytes" integer;