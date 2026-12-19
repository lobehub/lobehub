CREATE TABLE "agent_loop_plan_changes" (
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
ALTER TABLE "agent_loop_plans" ADD COLUMN "host_sources" jsonb;--> statement-breakpoint
ALTER TABLE "agent_loop_plan_changes" ADD CONSTRAINT "agent_loop_plan_changes_turn_id_agent_operations_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."agent_operations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_loop_plan_change_revision" ON "agent_loop_plan_changes" USING btree ("turn_id","revision");