-- The CHECK constraints on channel_members are added NOT VALID: their columns are new and empty, so
-- validating every existing row under the table lock would prove nothing. New writes are checked.
CREATE TABLE IF NOT EXISTS "channel_message_favorites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"message_id" uuid,
	"channel_id" text,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_members" ADD COLUMN IF NOT EXISTS "remark" text;--> statement-breakpoint
ALTER TABLE "channel_members" ADD COLUMN IF NOT EXISTS "nickname" text;--> statement-breakpoint
ALTER TABLE "channel_message_favorites" DROP CONSTRAINT IF EXISTS "channel_message_favorites_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "channel_message_favorites" ADD CONSTRAINT "channel_message_favorites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message_favorites" DROP CONSTRAINT IF EXISTS "channel_message_favorites_message_id_channel_messages_id_fk";--> statement-breakpoint
ALTER TABLE "channel_message_favorites" ADD CONSTRAINT "channel_message_favorites_message_id_channel_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."channel_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_message_favorites" DROP CONSTRAINT IF EXISTS "channel_message_favorites_channel_id_channels_id_fk";--> statement-breakpoint
ALTER TABLE "channel_message_favorites" ADD CONSTRAINT "channel_message_favorites_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "channel_message_favorites_user_message_unique" ON "channel_message_favorites" USING btree ("user_id","message_id") WHERE "channel_message_favorites"."message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_message_favorites_user_created_idx" ON "channel_message_favorites" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_message_favorites_message_id_idx" ON "channel_message_favorites" USING btree ("message_id") WHERE "channel_message_favorites"."message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_message_favorites_channel_id_idx" ON "channel_message_favorites" USING btree ("channel_id") WHERE "channel_message_favorites"."channel_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_members" DROP CONSTRAINT IF EXISTS "channel_members_remark_owner_check";--> statement-breakpoint
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_remark_owner_check" CHECK ("channel_members"."remark" IS NULL OR "channel_members"."actor_type" = 'user') NOT VALID;--> statement-breakpoint
ALTER TABLE "channel_members" DROP CONSTRAINT IF EXISTS "channel_members_nickname_owner_check";--> statement-breakpoint
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_nickname_owner_check" CHECK ("channel_members"."nickname" IS NULL OR "channel_members"."actor_type" = 'user') NOT VALID;
