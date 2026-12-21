ALTER TABLE "emoji_packs" ADD COLUMN IF NOT EXISTS "agent_id" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "emoji_packs" ADD CONSTRAINT "emoji_packs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "emoji_packs_agent_id_idx" ON "emoji_packs" USING btree ("agent_id");--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "emoji_packs" ADD CONSTRAINT "emoji_packs_agent_shape_check" CHECK ("emoji_packs"."scope" <> 'agent' OR ("emoji_packs"."user_id" IS NULL AND "emoji_packs"."workspace_id" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "emoji_packs" ADD CONSTRAINT "emoji_packs_agent_owner_check" CHECK ("emoji_packs"."agent_id" IS NULL OR "emoji_packs"."scope" = 'agent');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
