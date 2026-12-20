ALTER TABLE "agent_operations" ADD COLUMN IF NOT EXISTS "source_deleted_at" timestamp with time zone;--> statement-breakpoint
-- FK actions clear source IDs so the audit and usage row can outlive a conversation.
-- Distinguish a purge from a legitimate unlink while the source is still present.
-- Restrict the trigger to the three FK columns. Ordinary runtime updates never invoke it.
CREATE OR REPLACE FUNCTION "retire_deleted_operation_source"() RETURNS trigger AS $$
BEGIN
  IF (OLD.topic_id IS NOT NULL AND NEW.topic_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM topics WHERE id = OLD.topic_id))
     OR (OLD.thread_id IS NOT NULL AND NEW.thread_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM threads WHERE id = OLD.thread_id))
     OR (OLD.agent_id IS NOT NULL AND NEW.agent_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM agents WHERE id = OLD.agent_id)) THEN
    NEW.source_deleted_at := now();
    -- Keep the archive index until its normal cleanup has acknowledged object deletion.
    UPDATE agent_loop_trace_archives SET expires_at = NEW.source_deleted_at
      WHERE operation_id = OLD.id AND expires_at > NEW.source_deleted_at;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "retire_deleted_operation_source" ON "agent_operations";--> statement-breakpoint
CREATE TRIGGER "retire_deleted_operation_source"
  BEFORE UPDATE OF topic_id, thread_id, agent_id ON "agent_operations"
  FOR EACH ROW
  WHEN (OLD.source_deleted_at IS NULL AND (
    (OLD.topic_id IS NOT NULL AND NEW.topic_id IS NULL) OR
    (OLD.thread_id IS NOT NULL AND NEW.thread_id IS NULL) OR
    (OLD.agent_id IS NOT NULL AND NEW.agent_id IS NULL)))
  EXECUTE FUNCTION "retire_deleted_operation_source"();
