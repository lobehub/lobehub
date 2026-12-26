import { and, eq, gte, isNull, sql } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { redisService } from '@/server/services/redis';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';

import type { QueuedFollowUp } from './index';

const entryIds = sql<string[]>`${messages.metadata}->'loopLink'->'queuedEntryIds'`;
const userMessagesOf = (scope: SteerQueueScope) =>
  and(
    eq(messages.userId, scope.userId),
    eq(messages.topicId, scope.topicId),
    scope.threadId ? eq(messages.threadId, scope.threadId) : isNull(messages.threadId),
    eq(messages.role, 'user'),
  );

/** Records that the follow-ups a Go turn wrote since `start` are delivered. */
export const confirmJoined = async (db: LobeChatDatabase, scope: SteerQueueScope, start: Date) => {
  const joined = await db
    .select({ ids: entryIds })
    .from(messages)
    .where(
      and(
        userMessagesOf(scope),
        gte(messages.createdAt, start),
        sql`jsonb_typeof(${entryIds}) = 'array'`,
      ),
    );
  await redisService.steerQueue.confirmWritten(
    scope,
    joined.flatMap(({ ids }) => ids),
  );
};

/** Which of these follow-ups a Go turn wrote into the conversation, from the database alone. */
export const readWrittenFollowUps = async (
  db: LobeChatDatabase,
  scope: SteerQueueScope,
  entryIdList: string[],
): Promise<Set<string>> => {
  const ids = sql.join(
    entryIdList.map((id) => sql`${id}`),
    sql`,`,
  );
  const receipts = await db
    .select({ ids: entryIds })
    .from(messages)
    .where(and(userMessagesOf(scope), sql`jsonb_exists_any(${entryIds}, array[${ids}]::text[])`));
  return new Set(receipts.flatMap(({ ids }) => ids));
};

/** A new drain may include entries from a committed batch alongside new
 * sends. Check the individual receipts before deciding which ones to merge. */
export const unwrittenFollowUps = async (
  db: LobeChatDatabase,
  scope: SteerQueueScope,
  entries: QueuedFollowUp[],
) => {
  if (!entries.length) return [];
  const written = await readWrittenFollowUps(
    db,
    scope,
    entries.map(({ id }) => id),
  );
  const confirmed = entries.filter(({ id }) => written.has(id)).map(({ id }) => id);
  if (confirmed.length) await redisService.steerQueue.confirmWritten(scope, confirmed);
  return entries.filter(({ id }) => !written.has(id));
};
