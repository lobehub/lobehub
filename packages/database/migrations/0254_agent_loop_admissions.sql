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
CREATE UNIQUE INDEX IF NOT EXISTS "agent_loop_admission_holder" ON "agent_loop_admissions" USING btree ("holder_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_loop_admission_cleanup" ON "agent_loop_admissions" USING btree ("deployment_id","retry_at") WHERE "agent_loop_admissions"."phase" in ('preparing','needs_review');