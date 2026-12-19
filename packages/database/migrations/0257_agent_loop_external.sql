CREATE TABLE "agent_loop_external_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" text NOT NULL,
	"source_seq" integer NOT NULL,
	"event_key" text NOT NULL,
	"digest" text NOT NULL,
	"event_type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_loop_external_sessions" (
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
ALTER TABLE "agent_loop_external_events" ADD CONSTRAINT "agent_loop_external_events_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_loop_external_sessions" ADD CONSTRAINT "agent_loop_external_sessions_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_loop_external_seq" ON "agent_loop_external_events" USING btree ("turn_id","source_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_loop_external_event" ON "agent_loop_external_events" USING btree ("turn_id","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_loop_external_session" ON "agent_loop_external_sessions" USING btree ("session_id");