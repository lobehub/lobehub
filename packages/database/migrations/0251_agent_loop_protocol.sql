CREATE TABLE IF NOT EXISTS "agent_loop_actions" (
	"id" text PRIMARY KEY NOT NULL,
	"origin_turn" text NOT NULL,
	"owner_turn" text NOT NULL,
	"registration_id" text NOT NULL,
	"registration_digest" text NOT NULL,
	"proposal" text NOT NULL,
	"resource_version" text,
	"dispatch_id" text NOT NULL,
	"executor" text NOT NULL,
	"wait_in_turn" boolean NOT NULL,
	"status" text NOT NULL,
	"version" integer NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"claim_id" text,
	"claim_digest" text,
	"claimed_epoch" integer,
	"expires_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_admissions" (
	"turn_id" text PRIMARY KEY NOT NULL,
	"deployment_id" text NOT NULL,
	"user_id" text NOT NULL,
	"digest" text NOT NULL,
	"holder_id" text NOT NULL,
	"policy_version" integer DEFAULT 1 NOT NULL,
	"slot_mode" text NOT NULL,
	"hold_requested" boolean NOT NULL,
	"phase" text NOT NULL,
	"retry_at" timestamp with time zone NOT NULL,
	"retries" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_agent_revisions" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"written_row" text NOT NULL,
	"grant_row" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"request_key" text NOT NULL,
	"epoch" integer NOT NULL,
	"run_no" integer NOT NULL,
	"model" text NOT NULL,
	"provider" text NOT NULL,
	"digest" text NOT NULL,
	"status" text NOT NULL,
	"disposition" text,
	"evidence_version" integer DEFAULT 1 NOT NULL,
	"timing" jsonb,
	"usage" jsonb,
	"upstream_id" text,
	"completed_at" timestamp with time zone,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic_id" text NOT NULL,
	"scope_key" text NOT NULL,
	"branch" text NOT NULL,
	"active_turn_id" text,
	"manual_compact_through" text,
	"generation" integer DEFAULT 0 NOT NULL,
	"history_rev" integer DEFAULT 0 NOT NULL,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_cleanup" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deployment_id" text NOT NULL,
	"kind" text NOT NULL,
	"trace_prefix" text,
	"recheck_at" timestamp with time zone,
	"turn_id" text,
	"user_id" text,
	"workspace_id" text,
	"release_slot" boolean,
	"reason" text,
	"duration_ms" integer,
	"external_usage" jsonb,
	"source_seq" integer,
	"occurred_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_external_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"source_seq" integer NOT NULL,
	"event_key" text NOT NULL,
	"digest" text NOT NULL,
	"event_type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_external_sessions" (
	"turn_id" text PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"dispatch_id" text,
	"producer_id" uuid,
	"committed_seq" integer DEFAULT 0 NOT NULL,
	"last_step_index" integer DEFAULT 0 NOT NULL,
	"assistant_id" text NOT NULL,
	"tail_id" text NOT NULL,
	"finish_reason" text,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"logical_id" text NOT NULL,
	"message_id" text NOT NULL,
	"run_no" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"scope_key" text NOT NULL,
	"command_id" text NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"digest" text NOT NULL,
	"command" text NOT NULL,
	"agent_sender" jsonb,
	"successor_turn_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"deployment_id" text NOT NULL,
	"event_id" text NOT NULL,
	"kind" text NOT NULL,
	"generation" integer NOT NULL,
	"accepted_seq" integer NOT NULL,
	"external_usage" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ack_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_plan_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"revision" text NOT NULL,
	"previous_revision" text,
	"anchor" integer NOT NULL,
	"policy_version" text NOT NULL,
	"changes" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_plans" (
	"turn_id" text PRIMARY KEY NOT NULL,
	"branch_id" uuid NOT NULL,
	"cause_id" text NOT NULL,
	"plan" text NOT NULL,
	"host_context" text,
	"host_sources" jsonb,
	"digest" text NOT NULL,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action_id" text NOT NULL,
	"dispatch_id" text NOT NULL,
	"receipt_id" text NOT NULL,
	"digest" text NOT NULL,
	"receipt" text NOT NULL,
	"accepted_seq" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_result_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"receipt_id" uuid,
	"deployment_id" text NOT NULL,
	"scope" text NOT NULL,
	"digest" text NOT NULL,
	"size" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"retire_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_waits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"park_id" text NOT NULL,
	"deployment_id" text NOT NULL,
	"digest" text NOT NULL,
	"epoch" integer NOT NULL,
	"seen_seq" integer NOT NULL,
	"recovery" text NOT NULL,
	"parked_view" jsonb,
	"wait_for" jsonb NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"active" boolean NOT NULL,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_code_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"parent_action_id" text NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"definition_version" text NOT NULL,
	"args_digest" text NOT NULL,
	"sealed_arguments" text NOT NULL,
	"status" text NOT NULL,
	"version" integer NOT NULL,
	"decision_digest" text,
	"result_digest" text,
	"dispatched_at" timestamp with time zone,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_tool_sessions" (
	"action_id" text PRIMARY KEY NOT NULL,
	"deployment_id" text NOT NULL,
	"binding" text NOT NULL,
	"kind" text NOT NULL,
	"phase" text NOT NULL,
	"version" integer NOT NULL,
	"round" integer NOT NULL,
	"checkpoint" text,
	"response_digests" jsonb NOT NULL,
	"next_due" timestamp with time zone,
	"deadline" timestamp with time zone NOT NULL,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_trace_archives" (
	"operation_id" text PRIMARY KEY NOT NULL,
	"deployment_id" text NOT NULL,
	"epoch" integer NOT NULL,
	"received_seq" integer DEFAULT 0 NOT NULL,
	"covered_seq" integer DEFAULT 0 NOT NULL,
	"expected_seq" integer,
	"revision" integer DEFAULT 0 NOT NULL,
	"state" text NOT NULL,
	"cause" text,
	"missing_reason" text,
	"export_key" text,
	"retry_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_trace_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" text NOT NULL,
	"seq" integer NOT NULL,
	"epoch" integer NOT NULL,
	"run_no" integer NOT NULL,
	"step_type" text NOT NULL,
	"attempt_id" text,
	"action_id" text,
	"digest" text NOT NULL,
	"object_key" text NOT NULL,
	"object_offset" integer NOT NULL,
	"pool_index" jsonb,
	"size_bytes" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_loop_trace_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" text NOT NULL,
	"revision" integer NOT NULL,
	"covered_seq" integer NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_operations" ADD COLUMN IF NOT EXISTS "source_deleted_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_actions" ADD CONSTRAINT "agent_loop_actions_origin_turn_agent_operations_id_fk" FOREIGN KEY ("origin_turn") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_actions" ADD CONSTRAINT "agent_loop_actions_owner_turn_agent_operations_id_fk" FOREIGN KEY ("owner_turn") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_agent_revisions" ADD CONSTRAINT "agent_loop_agent_revisions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_attempts" ADD CONSTRAINT "agent_loop_attempts_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_branches" ADD CONSTRAINT "agent_loop_branches_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_external_events" ADD CONSTRAINT "agent_loop_external_events_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_external_sessions" ADD CONSTRAINT "agent_loop_external_sessions_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_history" ADD CONSTRAINT "agent_loop_history_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_history" ADD CONSTRAINT "agent_loop_history_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_inbox" ADD CONSTRAINT "agent_loop_inbox_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_outbox" ADD CONSTRAINT "agent_loop_outbox_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_plan_changes" ADD CONSTRAINT "agent_loop_plan_changes_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_plans" ADD CONSTRAINT "agent_loop_plans_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_plans" ADD CONSTRAINT "agent_loop_plans_branch_id_agent_loop_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."agent_loop_branches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_receipts" ADD CONSTRAINT "agent_loop_receipts_action_id_agent_loop_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."agent_loop_actions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_result_objects" ADD CONSTRAINT "agent_loop_result_objects_receipt_id_agent_loop_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."agent_loop_receipts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_waits" ADD CONSTRAINT "agent_loop_waits_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_code_calls" ADD CONSTRAINT "agent_loop_code_calls_parent_action_id_agent_loop_actions_id_fk" FOREIGN KEY ("parent_action_id") REFERENCES "public"."agent_loop_actions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_tool_sessions" ADD CONSTRAINT "agent_loop_tool_sessions_action_id_agent_loop_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."agent_loop_actions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_trace_archives" ADD CONSTRAINT "agent_loop_trace_archives_operation_id_agent_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_trace_steps" ADD CONSTRAINT "agent_loop_trace_steps_operation_id_agent_loop_trace_archives_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."agent_loop_trace_archives"("operation_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_loop_trace_versions" ADD CONSTRAINT "agent_loop_trace_versions_operation_id_agent_loop_trace_archives_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."agent_loop_trace_archives"("operation_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_action_dispatch" ON "agent_loop_actions" USING btree ("dispatch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_action_origin" ON "agent_loop_actions" USING btree ("origin_turn","registration_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_action_owner" ON "agent_loop_actions" USING btree ("owner_turn","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_action_expiry" ON "agent_loop_actions" USING btree ("deadline") WHERE "agent_loop_actions"."status" in ('pending','approved','claimed');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_admission_holder" ON "agent_loop_admissions" USING btree ("holder_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_admission_cleanup" ON "agent_loop_admissions" USING btree ("deployment_id","retry_at") WHERE "agent_loop_admissions"."phase" in ('preparing','needs_review');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_attempt_key" ON "agent_loop_attempts" USING btree ("turn_id","attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_attempt_request" ON "agent_loop_attempts" USING btree ("turn_id","request_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_attempt_pending" ON "agent_loop_attempts" USING btree ("status","created_at") WHERE "agent_loop_attempts"."status" in ('dispatched','unknown');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_branch_key" ON "agent_loop_branches" USING btree ("topic_id","scope_key","branch");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_cleanup_due" ON "agent_loop_cleanup" USING btree ("deployment_id","kind","next_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_external_seq" ON "agent_loop_external_events" USING btree ("turn_id","source_seq");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_external_event" ON "agent_loop_external_events" USING btree ("turn_id","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_external_session" ON "agent_loop_external_sessions" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_history_logical" ON "agent_loop_history" USING btree ("turn_id","logical_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_history_message" ON "agent_loop_history" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_inbox_command" ON "agent_loop_inbox" USING btree ("scope_key","command_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_inbox_seq" ON "agent_loop_inbox" USING btree ("turn_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_outbox_event" ON "agent_loop_outbox" USING btree ("deployment_id","event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_outbox_turn" ON "agent_loop_outbox" USING btree ("turn_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_outbox_due" ON "agent_loop_outbox" USING btree ("deployment_id","next_at") WHERE "agent_loop_outbox"."ack_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_plan_change_revision" ON "agent_loop_plan_changes" USING btree ("turn_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_plan_cause" ON "agent_loop_plans" USING btree ("branch_id","cause_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_receipt_dispatch" ON "agent_loop_receipts" USING btree ("dispatch_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_receipt_action_key" ON "agent_loop_receipts" USING btree ("action_id","receipt_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_result_receipt" ON "agent_loop_result_objects" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_result_due" ON "agent_loop_result_objects" USING btree ("deployment_id","next_at","id") WHERE "agent_loop_result_objects"."ready_at" is null OR "agent_loop_result_objects"."receipt_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_wait_decision" ON "agent_loop_waits" USING btree ("turn_id","park_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_wait_active" ON "agent_loop_waits" USING btree ("turn_id") WHERE "agent_loop_waits"."active";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_wait_due" ON "agent_loop_waits" USING btree ("deployment_id","deadline") WHERE "agent_loop_waits"."active";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_code_position" ON "agent_loop_code_calls" USING btree ("parent_action_id","position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_tool_due" ON "agent_loop_tool_sessions" USING btree ("deployment_id","next_due") WHERE "agent_loop_tool_sessions"."next_due" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_trace_archives_expiry_idx" ON "agent_loop_trace_archives" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_trace_archives_updated_idx" ON "agent_loop_trace_archives" USING btree ("deployment_id","updated_at","operation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_trace_archives_retry_idx" ON "agent_loop_trace_archives" USING btree ("deployment_id","retry_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_trace_steps_op_seq_idx" ON "agent_loop_trace_steps" USING btree ("operation_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_trace_versions_op_rev_idx" ON "agent_loop_trace_versions" USING btree ("operation_id","revision");--> statement-breakpoint

-- Source rows may be restored from the trash. Only a permanent removal
-- invalidates an operation, its diagnostic archive and private result copies.
CREATE OR REPLACE FUNCTION "retire_deleted_operation_source"() RETURNS trigger AS $$
BEGIN
  IF NEW.source_deleted_at IS NOT NULL
     OR (OLD.topic_id IS NOT NULL AND NEW.topic_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM topics WHERE id = OLD.topic_id))
     OR (OLD.thread_id IS NOT NULL AND NEW.thread_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM threads WHERE id = OLD.thread_id))
     OR (OLD.agent_id IS NOT NULL AND NEW.agent_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM agents WHERE id = OLD.agent_id)) THEN
    NEW.source_deleted_at := now();
    -- The archive index survives metadata replacement. Never extend an
    -- already expired archive or rely on a runtime tag to retire it.
    UPDATE agent_loop_trace_archives SET expires_at = least(expires_at, NEW.source_deleted_at)
      WHERE operation_id = OLD.id;
    IF FOUND OR coalesce(OLD.metadata->'loop'->>'deploymentId', '') <> '' THEN
      -- Only the owner can resolve a result. A successor that took ownership
      -- of an earlier action keeps its own reference until its source expires.
      UPDATE agent_loop_result_objects o SET receipt_id = NULL, next_at = now()
        FROM agent_loop_receipts r JOIN agent_loop_actions a ON a.id = r.action_id
        WHERE a.owner_turn = OLD.id AND r.id = o.receipt_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "retire_deleted_operation_source" ON "agent_operations";--> statement-breakpoint
CREATE TRIGGER "retire_deleted_operation_source"
  BEFORE UPDATE OF topic_id, thread_id, agent_id, source_deleted_at ON "agent_operations"
  FOR EACH ROW
  WHEN (OLD.source_deleted_at IS NULL AND (
    NEW.source_deleted_at IS NOT NULL OR
    (OLD.topic_id IS NOT NULL AND NEW.topic_id IS NULL) OR
    (OLD.thread_id IS NOT NULL AND NEW.thread_id IS NULL) OR
    (OLD.agent_id IS NOT NULL AND NEW.agent_id IS NULL)))
  EXECUTE FUNCTION "retire_deleted_operation_source"();--> statement-breakpoint

-- Operations intentionally keep an audit owner without a user FK. Private
-- copies still retire when that account disappears from a surviving workspace.
CREATE OR REPLACE FUNCTION "retire_loop_account"() RETURNS trigger AS $$
BEGIN
  UPDATE agent_operations op SET source_deleted_at = now()
    WHERE op.user_id = OLD.id AND op.source_deleted_at IS NULL
      AND (coalesce(op.metadata->'loop'->>'deploymentId', '') <> ''
        OR EXISTS (SELECT 1 FROM agent_loop_trace_archives WHERE operation_id = op.id));
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "retire_loop_account" ON "users";--> statement-breakpoint
CREATE TRIGGER "retire_loop_account" AFTER DELETE ON "users"
  FOR EACH ROW EXECUTE FUNCTION "retire_loop_account"();--> statement-breakpoint

-- A workspace cascade removes the operation AND its ordinary outbox. Capture
-- only obligations which have not been acknowledged, before child FK actions.
-- The row lock serializes with settlement and the producer's usage transaction.
CREATE OR REPLACE FUNCTION "retire_loop_operation"() RETURNS trigger AS $$
DECLARE
  state jsonb := OLD.metadata->'loop';
  deployment text := state->>'deploymentId';
  archive_deployment text;
  tenant text;
  finished boolean := coalesce(state->>'phase', '') = 'committed';
  cutoff numeric;
  origin numeric;
  elapsed numeric;
BEGIN
  -- Look up the index before the FK cascade, even for a detached operation
  -- whose current metadata no longer mentions the loop. A full capture may
  -- also have an upload in flight before the first index transaction.
  SELECT deployment_id INTO archive_deployment FROM agent_loop_trace_archives
    WHERE operation_id = OLD.id;
  IF archive_deployment IS NULL AND state->>'tracePolicy' = 'full' THEN
    archive_deployment := deployment;
  END IF;
  IF coalesce(archive_deployment, '') <> '' THEN
    -- Match archiveRoot(JSON.stringify([workspaceId,userId]), operationId)
    -- exactly, including JSON escapes. Only the two digests survive.
    tenant := '[' || coalesce(to_json(OLD.workspace_id)::text, 'null')
      || ',' || to_json(OLD.user_id)::text || ']';
    INSERT INTO agent_loop_cleanup(deployment_id,kind,trace_prefix,recheck_at)
    VALUES (archive_deployment,'trace','agent-traces/v1/'
      || encode(sha256(convert_to(tenant,'UTF8')),'hex') || '/'
      || encode(sha256(convert_to(OLD.id,'UTF8')),'hex') || '/', now() + interval '24 hours');
  END IF;

  -- A trace locator alone is never evidence of a billing obligation.
  IF coalesce(deployment, '') = '' THEN RETURN OLD; END IF;
  IF state->>'pending' = 'true' THEN
    -- The normal settlement subtracts parked time. Do the same for a run
    -- interrupted by the deletion itself, including its currently open wait.
    IF finished THEN
      elapsed := OLD.processing_time_ms;
    ELSE
      cutoff := floor(extract(epoch from clock_timestamp()) * 1000);
      origin := floor(extract(epoch from coalesce(OLD.started_at, OLD.created_at)) * 1000);
      elapsed := least(cutoff, coalesce((state->>'waitStartedAtMs')::numeric,cutoff)) - origin;
    END IF;
    IF elapsed IS NOT NULL THEN
      elapsed := greatest(0,least(2147483647,elapsed) - coalesce((state->>'waitDurationMs')::numeric,0));
    END IF;
    INSERT INTO agent_loop_cleanup(deployment_id,kind,turn_id,user_id,release_slot,reason,duration_ms)
    VALUES (deployment,'settle',OLD.id,OLD.user_id,
      OLD.workspace_id IS NULL AND NOT jsonb_exists(state,'agentShare')
        AND coalesce(state->>'slotMode','') <> 'exempt',
      CASE WHEN finished THEN coalesce(state->>'billingReason',OLD.status) ELSE 'interrupted' END,
      elapsed::integer);
  END IF;

  INSERT INTO agent_loop_cleanup(deployment_id,kind,turn_id,user_id,workspace_id,external_usage,source_seq,occurred_at)
    SELECT deployment,'external-usage',OLD.id,OLD.user_id,OLD.workspace_id,
      e.external_usage,e.accepted_seq,e.created_at
    FROM agent_loop_outbox e
    WHERE e.turn_id = OLD.id AND e.deployment_id = deployment
      AND e.kind = 'external-usage' AND e.ack_at IS NULL AND e.external_usage IS NOT NULL;

  DELETE FROM agent_loop_admissions
    WHERE turn_id = OLD.id AND deployment_id = deployment AND phase IN ('bound','settled');
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "retire_loop_operation" ON "agent_operations";--> statement-breakpoint
CREATE TRIGGER "retire_loop_operation" BEFORE DELETE ON "agent_operations"
  FOR EACH ROW EXECUTE FUNCTION "retire_loop_operation"();
