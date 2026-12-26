import { and, asc, between, eq, isNotNull, or, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { buildWorkspaceWhere } from '../utils/workspace';

const MINUTE = 60_000;
/** A tool call is stored before it runs; a create command may follow other work in one shell call. */
const LOOKBACK = 30 * MINUTE;
/** Some runs store the tool message only once the call has returned. */
const LOOKAHEAD = 10 * MINUTE;

/**
 * The conversation whose tool call created this goal, for a goal whose row does
 * not name one: goals the `/goal` tool made before it recorded its topic, and
 * standalone goals an agent made with `lh goal create` in a chat.
 *
 * Read from the call itself — the tool's result state, or a create command
 * whose output names the goal. Only the goal agent's messages around the
 * creation time are considered, which is what keeps this off a history scan.
 */
export const findGoalCreatingTopicId = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  goal: { agentId: string | null; createdAt: Date; id: string },
): Promise<string | undefined> => {
  if (!goal.agentId) return;
  const createdAt = goal.createdAt.getTime();

  const [row] = await db
    .select({ topicId: messages.topicId })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.agentId, goal.agentId),
        between(
          messages.createdAt,
          new Date(createdAt - LOOKBACK),
          new Date(createdAt + LOOKAHEAD),
        ),
        isNotNull(messages.topicId),
        buildWorkspaceWhere(scope, messages),
        or(
          and(
            eq(messagePlugins.apiName, 'createGoal'),
            sql`${messagePlugins.state}->>'goalId' = ${goal.id}`,
          ),
          and(
            sql`${messagePlugins.arguments} ~ 'goal\\s+create'`,
            sql`strpos(${messages.content}, ${goal.id}) > 0`,
          ),
        ),
      ),
    )
    .orderBy(asc(messages.createdAt))
    .limit(1);

  return row?.topicId ?? undefined;
};
