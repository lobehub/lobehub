CREATE TABLE IF NOT EXISTS "channel_message_pins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" text NOT NULL,
	"message_id" uuid NOT NULL,
	"pinned_by_member_id" uuid,
	"pinned_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_message_pins" DROP CONSTRAINT IF EXISTS "channel_message_pins_channel_id_channels_id_fk";--> statement-breakpoint
ALTER TABLE "channel_message_pins" ADD CONSTRAINT "channel_message_pins_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message_pins" DROP CONSTRAINT IF EXISTS "channel_message_pins_pinned_by_member_id_channel_members_id_fk";--> statement-breakpoint
ALTER TABLE "channel_message_pins" ADD CONSTRAINT "channel_message_pins_pinned_by_member_id_channel_members_id_fk" FOREIGN KEY ("pinned_by_member_id") REFERENCES "public"."channel_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message_pins" DROP CONSTRAINT IF EXISTS "channel_message_pins_message_fk";--> statement-breakpoint
ALTER TABLE "channel_message_pins" ADD CONSTRAINT "channel_message_pins_message_fk" FOREIGN KEY ("channel_id","message_id") REFERENCES "public"."channel_messages"("channel_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "channel_message_pins_channel_message_unique" ON "channel_message_pins" USING btree ("channel_id","message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_message_pins_channel_id_idx" ON "channel_message_pins" USING btree ("channel_id");