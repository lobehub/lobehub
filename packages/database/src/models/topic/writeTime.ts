import { sql } from 'drizzle-orm';

import { topics } from '../../schemas';

// The Go engine writes its topics with the database clock, also from another
// process. A server that waited on a lock, or whose clock is behind, must not
// move the sort key of such a topic back.
export const topicWriteTime = () =>
  sql<Date>`case when ${topics.metadata} ->> 'harness' = 'go-v1'
    then greatest(${topics.updatedAt}, clock_timestamp())
    else ${new Date().toISOString()}::timestamptz end`;
