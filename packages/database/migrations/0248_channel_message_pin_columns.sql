-- Pins move onto the message row; the table from 0247 never held data in production.
DROP TABLE IF EXISTS "channel_message_pins";--> statement-breakpoint
ALTER TABLE "channel_messages" ADD COLUMN IF NOT EXISTS "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_messages" ADD COLUMN IF NOT EXISTS "pinned_by_member_id" uuid;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_messages_pinned_idx" ON "channel_messages" USING btree ("channel_id") WHERE "channel_messages"."pinned_at" is not null;
