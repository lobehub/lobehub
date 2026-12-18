ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "blocked_topic_id" text;--> statement-breakpoint
ALTER TABLE "channel_jobs" DROP CONSTRAINT IF EXISTS "channel_jobs_blocked_topic_id_topics_id_fk";--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD CONSTRAINT "channel_jobs_blocked_topic_id_topics_id_fk" FOREIGN KEY ("blocked_topic_id") REFERENCES "public"."topics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_jobs_blocked_topic_idx" ON "channel_jobs" USING btree ("blocked_topic_id") WHERE "channel_jobs"."blocked_topic_id" IS NOT NULL;
