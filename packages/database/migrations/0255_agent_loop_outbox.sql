CREATE TABLE IF NOT EXISTS "agent_loop_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"deployment_id" text NOT NULL,
	"event_id" text NOT NULL,
	"kind" text NOT NULL,
	"generation" integer NOT NULL,
	"accepted_seq" integer NOT NULL,
	"external_usage" jsonb,
	"handoff" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ack_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_outbox_event" ON "agent_loop_outbox" USING btree ("deployment_id","event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_outbox_retire" ON "agent_loop_outbox" USING btree ("deployment_id","ack_at") WHERE "agent_loop_outbox"."ack_at" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_outbox_turn" ON "agent_loop_outbox" USING btree ("turn_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_outbox_publication" ON "agent_loop_outbox" USING btree ("deployment_id","ack_at") WHERE "agent_loop_outbox"."kind" = 'published' and "agent_loop_outbox"."ack_at" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_outbox_due" ON "agent_loop_outbox" USING btree ("deployment_id",(case
    when "kind"='admission' and "handoff"->>'phase'='bound' then 'bound'
    when "kind" in ('session','admission','archive','published','purge','repair','external-usage','signal') then "kind"
    else 'delivery' end),"next_at","id") WHERE "agent_loop_outbox"."ack_at" is null;
--> statement-breakpoint
-- An unannounced FK cascade or direct DELETE can erase the only clock for
-- the interrupted-run fee. Freeze only the existing bound receipt, never
-- an operation payload. No hook on step, lease or progress updates.
CREATE OR REPLACE FUNCTION "agent_loop_freeze_interruption"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  current_loop jsonb := OLD.metadata->'loop';
  stopped_at timestamptz := clock_timestamp();
  evidence jsonb := '{}'::jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.topic_id, OLD.thread_id, OLD.agent_id, OLD.workspace_id)
      IS NOT DISTINCT FROM (NEW.topic_id, NEW.thread_id, NEW.agent_id, NEW.workspace_id) THEN
    RETURN NULL;
  END IF;

  -- Park and Commit have already stored the authoritative net duration.
  -- A resumed turn supersedes the last Park receipt. Do not count its wait.
  IF current_loop->>'phase' IN ('queued','claimed','dispatched')
      AND OLD.started_at IS NOT NULL
      AND coalesce(current_loop->>'waitDurationMs', '0') ~ '^[0-9]{1,16}$' THEN
    evidence := jsonb_build_object('reason','interrupted','durationMs',
      greatest(0, least(2147483647, floor(extract(epoch FROM stopped_at - OLD.started_at) * 1000)
        - coalesce((current_loop->>'waitDurationMs')::bigint, 0)))::integer);
  END IF;

  UPDATE "agent_loop_outbox"
    SET handoff = (CASE WHEN current_loop->>'phase' IN ('parked','committed')
                      THEN handoff ELSE handoff - 'durationMs' - 'reason' END)
                  || evidence || jsonb_build_object('detachedAt',stopped_at),
        next_at = stopped_at
    WHERE turn_id = OLD.id AND deployment_id = current_loop->>'deploymentId'
      AND kind = 'admission' AND ack_at IS NULL
      AND handoff->>'phase' = 'bound' AND handoff->>'userId' = OLD.user_id
      AND NOT jsonb_exists(handoff, 'detachedAt');
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "agent_loop_freeze_interruption" ON "agent_operations";
--> statement-breakpoint
CREATE TRIGGER "agent_loop_freeze_interruption"
AFTER DELETE OR UPDATE OF "topic_id", "thread_id", "agent_id", "workspace_id" ON "agent_operations"
FOR EACH ROW WHEN (OLD.metadata->'loop'->>'deploymentId' IS NOT NULL)
EXECUTE FUNCTION "agent_loop_freeze_interruption"();
