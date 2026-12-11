-- Statistics for the "message not deleted" predicate every channel read filters on:
-- COALESCE(metadata ->> 'deletedAt', '') = ''. Without them Postgres has no statistics for the
-- expression and assumes it keeps 0.5% of rows, so a "newest message of a Channel" walk
-- (ORDER BY sequence DESC LIMIT 1) is estimated to find under one match and loses the early stop
-- LIMIT gives it: the planner takes a bitmap scan over every message of the Channel and sorts
-- them instead of reading the index backward to the first row. With the statistics it sees that
-- almost every message stands. Creating them takes no lock that blocks reads or writes, and
-- ANALYZE samples a fixed number of rows, so this is quick on any table size.
CREATE STATISTICS IF NOT EXISTS "channel_messages_not_deleted_stat" ON (COALESCE("metadata" ->> 'deletedAt', '')) FROM "channel_messages";--> statement-breakpoint
ANALYZE "channel_messages";
