ALTER TABLE "agent_loop_inbox" ADD COLUMN "agent_sender" jsonb;--> statement-breakpoint
ALTER TABLE "agent_loop_trace_steps" ADD COLUMN "pool_index" jsonb;