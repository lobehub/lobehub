import dayjs from 'dayjs';
import { and, desc, eq, gte, max, sql } from 'drizzle-orm';

import { messages, topics, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { notTrashed } from '../../utils/softDelete';
import { hasLiveParentTopic } from '../../utils/topicVisibility';

/** Newest conversations searched for the user's last message. */
const RECENT_ACTIVITY_TOPICS = 50;
/** A message this recent answers whether the user is dormant without looking further. */
const RECENT_ACTIVITY_DAYS = 30;

/** When the user last wrote in their newest conversations, if that is recent. */
const findRecentUserMessageTime = async (
  db: LobeChatDatabase,
  userId: string,
): Promise<Date | undefined> => {
  const newestTopics = db
    .select({ id: topics.id })
    .from(topics)
    .where(and(eq(topics.userId, userId), notTrashed(topics.isDeleted)))
    .orderBy(desc(topics.updatedAt))
    .limit(RECENT_ACTIVITY_TOPICS)
    .as('newest_topics');
  const newestMessage = db
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, newestTopics.id),
        eq(messages.userId, userId),
        eq(messages.role, 'user'),
        notTrashed(messages.isDeleted),
        gte(messages.createdAt, dayjs().subtract(RECENT_ACTIVITY_DAYS, 'day').toDate()),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1)
    .as('newest_message');
  const [row] = await db
    .select({ createdAt: newestMessage.createdAt })
    .from(newestTopics)
    .innerJoinLateral(newestMessage, sql`true`)
    .orderBy(desc(newestMessage.createdAt))
    .limit(1);

  return row?.createdAt;
};

/**
 * When the user joined and last wrote a message.
 *
 * A message in one of the newest conversations is enough to call the user active, and finding it
 * takes a few index lookups. Only without a recent one is every message of the user read, which
 * takes seconds for a heavy account. For an active user the time can therefore be slightly older
 * than the true newest one.
 */
export const getUserActivitySummary = async (
  db: LobeChatDatabase,
  userId: string,
): Promise<{ lastUserMessageAt: Date | null; userCreatedAt: Date | null }> => {
  const recent = await findRecentUserMessageTime(db, userId);
  if (recent) {
    const user = await db.query.users.findFirst({
      columns: { createdAt: true },
      where: eq(users.id, userId),
    });

    return { lastUserMessageAt: recent, userCreatedAt: user?.createdAt ?? null };
  }

  const [summary] = await db
    .select({
      lastUserMessageAt: max(messages.createdAt),
      userCreatedAt: users.createdAt,
    })
    .from(users)
    .leftJoin(
      messages,
      and(
        eq(messages.userId, users.id),
        eq(messages.role, 'user'),
        notTrashed(messages.isDeleted),
        hasLiveParentTopic(messages.topicId),
      ),
    )
    .where(eq(users.id, userId))
    .groupBy(users.createdAt);

  return {
    lastUserMessageAt: summary?.lastUserMessageAt ?? null,
    userCreatedAt: summary?.userCreatedAt ?? null,
  };
};
