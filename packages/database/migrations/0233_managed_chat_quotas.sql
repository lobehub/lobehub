CREATE TABLE "managed_chat_quotas" (
  "remaining" integer NOT NULL,
  "user_id" text PRIMARY KEY NOT NULL,
  CONSTRAINT "managed_chat_quotas_remaining_nonnegative" CHECK ("managed_chat_quotas"."remaining" >= 0),
  CONSTRAINT "managed_chat_quotas_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users" ("id") ON DELETE CASCADE
);
