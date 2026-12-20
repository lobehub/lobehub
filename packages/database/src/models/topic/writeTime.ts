import { sql } from 'drizzle-orm';

import { topics } from '../../schemas';

// The INSERT default and all status changes use the database clock. A writer
// may have previously supplied a later app timestamp. Keep the topic's sort key
// monotonic, even after waiting on a lock held by that writer.
export const topicWriteTime = () => sql<Date>`greatest(${topics.updatedAt}, clock_timestamp())`;
