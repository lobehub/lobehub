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
    when "kind" in ('session','admission','archive','published','purge','repair','external-usage') then "kind"
    else 'delivery' end),"next_at","id") WHERE "agent_loop_outbox"."ack_at" is null;