-- Indexes for the ON DELETE actions a recycle-bin purge fires. Hard-deleting a topic or an agent
-- makes Postgres look up every row that references it, once per deleted row; without an index on
-- the referencing column each lookup is a full scan. A purged agent cascades to all its topics, so
-- one agent root scanned agent_quota_usage_ledger once per topic, and trash.emptyTrash /
-- trash.purge ran into the 300s function limit and rolled back, leaving the root in the bin.
-- Create them on production with CREATE INDEX CONCURRENTLY before this migration ships, so this
-- no-ops there: drizzle runs a migration inside a transaction, where CONCURRENTLY is not allowed
-- and a plain CREATE INDEX would block writes to these tables for the whole build. Small databases
-- (self-hosted, preview, tests) just build them here.
CREATE INDEX IF NOT EXISTS "agent_documents_deleted_by_agent_id_idx" ON "agent_documents" USING btree ("deleted_by_agent_id") WHERE "agent_documents"."deleted_by_agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_eval_run_topics_topic_id_idx" ON "agent_eval_run_topics" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_quota_usage_ledger_topic_id_idx" ON "agent_quota_usage_ledger" USING btree ("topic_id") WHERE "agent_quota_usage_ledger"."topic_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_quota_usage_ledger_agent_id_idx" ON "agent_quota_usage_ledger" USING btree ("agent_id") WHERE "agent_quota_usage_ledger"."agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artboard_comments_author_agent_id_idx" ON "artboard_comments" USING btree ("author_agent_id") WHERE "artboard_comments"."author_agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_messages_agent_id_idx" ON "channel_messages" USING btree ("agent_id") WHERE "channel_messages"."agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_groups_agents_agent_id_idx" ON "chat_groups_agents" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dashboards_agent_id_idx" ON "dashboards" USING btree ("agent_id") WHERE "dashboards"."agent_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "goal_node_decisions_resolved_by_agent_id_idx" ON "goal_node_decisions" USING btree ("resolved_by_agent_id") WHERE "goal_node_decisions"."resolved_by_agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "goal_nodes_created_by_agent_id_idx" ON "goal_nodes" USING btree ("created_by_agent_id") WHERE "goal_nodes"."created_by_agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scm_change_requests_task_id_idx" ON "scm_change_requests" USING btree ("task_id") WHERE "scm_change_requests"."task_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_agent_id_idx" ON "signals" USING btree ("agent_id") WHERE "signals"."agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signal_decisions_topic_id_idx" ON "signal_decisions" USING btree ("topic_id") WHERE "signal_decisions"."topic_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_activities_actor_agent_id_idx" ON "task_activities" USING btree ("actor_agent_id") WHERE "task_activities"."actor_agent_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_current_topic_id_idx" ON "tasks" USING btree ("current_topic_id") WHERE "tasks"."current_topic_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "widgets_agent_id_idx" ON "widgets" USING btree ("agent_id") WHERE "widgets"."agent_id" IS NOT NULL;
