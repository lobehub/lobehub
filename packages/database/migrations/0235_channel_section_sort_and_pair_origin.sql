ALTER TABLE "channel_members" ADD COLUMN IF NOT EXISTS "section_sort" integer;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "agent_pair_origin_id" text;--> statement-breakpoint
ALTER TABLE "channels" DROP CONSTRAINT IF EXISTS "channels_agent_pair_origin_id_channels_id_fk";--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_agent_pair_origin_id_channels_id_fk" FOREIGN KEY ("agent_pair_origin_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;
