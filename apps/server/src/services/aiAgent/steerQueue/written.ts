import { and, eq, isNull, sql } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { redisService } from '@/server/services/redis';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';

import type { QueuedFollowUp } from './index';

/** A new drain may include entries from a committed batch alongside new
 * sends. Check the individual receipts before deciding which ones to merge. */
export const unwrittenFollowUps = async (
  db: LobeChatDatabase,
  scope: SteerQueueScope,
  entries: QueuedFollowUp[],
) => {
  if (!entries.length) return [];
  const ids = sql.join(
    entries.map(({ id }) => sql`${id}`),
    sql`,`,
  );
  const key = sql`${messages.metadata}->'loopLink'->'queuedEntryIds'`;
  const receipts = await db
    .select({ ids: sql<string[]>`${key}` })
    .from(messages)
    .where(
      and(
        eq(messages.userId, scope.userId),
        eq(messages.topicId, scope.topicId),
        scope.threadId ? eq(messages.threadId, scope.threadId) : isNull(messages.threadId),
        eq(messages.role, 'user'),
        sql`jsonb_exists_any(${key}, array[${ids}]::text[])`,
      ),
    );
  const written = new Set(receipts.flatMap(({ ids }) => ids));
  const confirmed = entries.filter(({ id }) => written.has(id)).map(({ id }) => id);
  if (confirmed.length) await redisService.steerQueue.confirmWritten(scope, confirmed);
  return entries.filter(({ id }) => !written.has(id));
};
