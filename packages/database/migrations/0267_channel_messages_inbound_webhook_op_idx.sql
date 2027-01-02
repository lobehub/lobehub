-- Partial expression index for looking up inbound-webhook delivery posts on `channel_messages`
-- without scanning an agent's full channel message history.
-- On production, build the index CONCURRENTLY before deploying this migration so the statement
-- below is a no-op and never blocks writes to `channel_messages`:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "channel_messages_inbound_webhook_op_idx" ON "channel_messages" USING btree (("metadata"->>'webhookId'),("metadata"->>'operationId')) WHERE ("channel_messages"."metadata"->>'source') = 'inbound-webhook';
--
CREATE INDEX IF NOT EXISTS "channel_messages_inbound_webhook_op_idx" ON "channel_messages" USING btree (("metadata"->>'webhookId'),("metadata"->>'operationId')) WHERE ("channel_messages"."metadata"->>'source') = 'inbound-webhook';
