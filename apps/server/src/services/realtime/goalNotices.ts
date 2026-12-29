import { REALTIME_USER_TOPICS } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { inArray } from 'drizzle-orm';

import { goals } from '@/database/schemas';
import { canNotifyUsers, notifyUsers } from '@/server/services/user/notify';
import { after } from '@/server/utils/scheduleAfterResponse';

import { resolveRecipients } from './recipients';

/**
 * How long a goal must go unchanged before its notice goes out. Goal writers announce inside
 * their transaction, so this lets the write land before a client re-reads it; a coordinator step
 * writing many rows folds into one notice.
 */
export const GOAL_NOTICE_SETTLE_MS = 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Builds the listener the server registers with `registerGoalChangeListener`: it tells the
 * clients that can see a changed goal (its owner, plus every workspace member for a public
 * workspace goal) on the `goals` topic, once the goal has stopped changing for a moment.
 */
export const createGoalNoticeSender = ({
  getDB,
}: {
  getDB: () => Promise<LobeChatDatabase>;
}): ((goalId: string) => void) => {
  /** Goal id → when it may be announced: `GOAL_NOTICE_SETTLE_MS` after its latest change. */
  const due = new Map<string, number>();
  let sending = false;

  const send = async (goalIds: string[]) => {
    const db = await getDB();
    const rows = await db
      .select({
        id: goals.id,
        userId: goals.userId,
        visibility: goals.visibility,
        workspaceId: goals.workspaceId,
      })
      .from(goals)
      .where(inArray(goals.id, goalIds));
    const recipients = await Promise.all(
      rows.map(({ userId, visibility, workspaceId }) =>
        resolveRecipients(
          workspaceId && visibility === 'public'
            ? { db, userIds: [userId], workspaceId }
            : { userIds: [userId] },
        ),
      ),
    );
    const userIds = [...new Set(recipients.flat())];
    if (userIds.length > 0) await notifyUsers(REALTIME_USER_TOPICS.goals, userIds);
  };

  const drain = async () => {
    try {
      while (due.size > 0) {
        const wait = Math.min(...due.values()) - Date.now();
        if (wait > 0) await sleep(wait);
        const now = Date.now();
        const ready = [...due].filter(([, at]) => at <= now).map(([goalId]) => goalId);
        for (const goalId of ready) due.delete(goalId);
        if (ready.length === 0) continue;
        await send(ready).catch((error) => {
          console.error('[GoalNotices] failed to announce changed goals:', error);
        });
      }
    } finally {
      sending = false;
    }
  };

  return (goalId) => {
    // Self-hosted without a gateway: nobody can hear it.
    if (!canNotifyUsers()) return;
    due.set(goalId, Date.now() + GOAL_NOTICE_SETTLE_MS);
    if (sending) return;
    sending = true;
    after(drain);
  };
};
