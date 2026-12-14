ALTER TABLE "documents" ADD CONSTRAINT "documents_parent_id_not_self" CHECK ("documents"."parent_id" IS NULL OR "documents"."parent_id" <> "documents"."id") NOT VALID;--> statement-breakpoint
ALTER TABLE "documents" VALIDATE CONSTRAINT "documents_parent_id_not_self";
