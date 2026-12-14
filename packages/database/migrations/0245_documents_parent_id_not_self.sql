-- NOT VALID: new and updated rows are checked from now on, without scanning the
-- existing table under an ACCESS EXCLUSIVE lock or failing the deploy on a
-- self-parented row written before the write path validated parents. Re-root
-- such rows (knowledgeBase.repairKnowledgeTree), then run
-- `ALTER TABLE "documents" VALIDATE CONSTRAINT "documents_parent_id_not_self";`
-- which only takes a SHARE UPDATE EXCLUSIVE lock.
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_parent_id_not_self";--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_parent_id_not_self" CHECK ("documents"."parent_id" IS NULL OR "documents"."parent_id" <> "documents"."id") NOT VALID;
