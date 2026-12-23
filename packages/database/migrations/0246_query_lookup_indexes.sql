-- Indexes for lookups that scanned far more rows than they return: the latest messages of a topic,
-- the ON DELETE actions fired by deleting files, knowledge bases and goals, messages addressed to
-- an agent, and runs still marked running.
-- On production, run each statement with CONCURRENTLY before this migration ships, the DROP last,
-- so this no-ops there: drizzle runs a migration inside a transaction, where CONCURRENTLY is not
-- allowed and a plain CREATE INDEX would block writes to these tables for the whole build. Small
-- databases (self-hosted, preview, tests) just build them here.
CREATE INDEX IF NOT EXISTS "acceptance_review_marks_screenshot_file_id_idx" ON "acceptance_review_marks" USING btree ("screenshot_file_id") WHERE "acceptance_review_marks"."screenshot_file_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_uploads_file_id_idx" ON "file_uploads" USING btree ("file_id") WHERE "file_uploads"."file_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "goal_subscriptions_goal_id_idx" ON "goal_subscriptions" USING btree ("goal_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_tts_file_id_idx" ON "message_tts" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_topic_id_created_at_idx" ON "messages" USING btree ("topic_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_target_id_idx" ON "messages" USING btree ("target_id") WHERE "messages"."target_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rag_eval_dataset_records_dataset_id_idx" ON "rag_eval_dataset_records" USING btree ("dataset_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rag_eval_datasets_knowledge_base_id_idx" ON "rag_eval_datasets" USING btree ("knowledge_base_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rag_eval_evaluations_dataset_id_idx" ON "rag_eval_evaluations" USING btree ("dataset_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rag_eval_evaluations_knowledge_base_id_idx" ON "rag_eval_evaluations" USING btree ("knowledge_base_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_topics_running_operation_id_idx" ON "task_topics" USING btree ("operation_id") WHERE "task_topics"."status" = 'running';--> statement-breakpoint
DROP INDEX IF EXISTS "messages_topic_id_idx";
