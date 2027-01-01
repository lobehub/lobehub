CREATE TABLE IF NOT EXISTS "device_key_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"challenge" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "device_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"algorithm" varchar(20) NOT NULL,
	"public_key" text NOT NULL,
	"name" text NOT NULL,
	"platform" varchar(20) NOT NULL,
	"level" varchar(20) NOT NULL,
	"degraded_reason" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_key_challenges" DROP CONSTRAINT IF EXISTS "device_key_challenges_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "device_key_challenges" ADD CONSTRAINT "device_key_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_keys" DROP CONSTRAINT IF EXISTS "device_keys_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "device_keys" ADD CONSTRAINT "device_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_key_challenges_challenge_unique" ON "device_key_challenges" USING btree ("challenge");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_key_challenges_user_id_idx" ON "device_key_challenges" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_keys_user_id_public_key_unique" ON "device_keys" USING btree ("user_id","public_key");