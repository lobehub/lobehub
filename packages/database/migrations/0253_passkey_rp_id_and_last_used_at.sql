ALTER TABLE "passkey" ADD COLUMN IF NOT EXISTS "lastUsedAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "passkey" ADD COLUMN IF NOT EXISTS "rpId" text;