import { REALTIME_USER_TOPICS } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { inArray } from 'drizzle-orm';

import { tasks } from '@/database/schemas';
import type { TaskChange } from '@/database/utils/taskChanges';
import { canNotifyUsers, notifyUsers } from '@/server/services/user/notify';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { resolveRecipients } from './recipients';

/**
 * How long a task must go unchanged before its notice goes out. Status writers announce as the
 * write lands, so this lets the transaction commit before a client re-reads it; a lifecycle step
 * writing several rows folds into one notice.
 */
export const TASK_NOTICE_SETTLE_MS = 1000;
/** How long to wait before asking again whether the announced write has become visible. */
export const TASK_NOTICE_RECHECK_MS = 250;
/** Longest a notice waits for its write to commit before it is dropped. */
const TASK_NOTICE_COMMIT_TIMEOUT_MS = 15_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface PendingTaskChange {
  deadlineAt: number;
  dueAt: number;
  updatedAt: number;
}

/**
 * Builds the listener the server registers with `registerTaskChangeListener`: it tells the
 * clients that can see a changed task (its creator, plus every workspace member for a public
 * workspace task) on the `tasks` topic, once the task has stopped changing for a moment and the
 * announced write is visible.
 */
export const createTaskNoticeSender = ({
  getDB,
}: {
  getDB: () => Promise<LobeChatDatabase>;
}): ((change: TaskChange) => void) => {
  /** Task id → when it may be announced, the write it waits for and its final deadline. */
  const due = new Map<string, PendingTaskChange>();
  let sending = false;

  const send = async (entries: [string, PendingTaskChange][]) => {
    const db = await getDB();
    const rows = await db
      .select({
        id: tasks.id,
        createdByUserId: tasks.createdByUserId,
        visibility: tasks.visibility,
        workspaceId: tasks.workspaceId,
        updatedAt: tasks.updatedAt,
      })
      .from(tasks)
      .where(
        inArray(
          tasks.id,
          entries.map(([taskId]) => taskId),
        ),
      );
    const byId = new Map(rows.map((row) => [row.id, row]));

    const committed = [];
    const unconfirmed: [string, PendingTaskChange][] = [];
    for (const [taskId, pending] of entries) {
      const row = byId.get(taskId);
      if (!row) continue;
      if (row.updatedAt.getTime() >= pending.updatedAt) committed.push(row);
      else if (Date.now() < pending.deadlineAt) unconfirmed.push([taskId, pending]);
    }

    if (committed.length > 0) {
      const creatorIds = new Set<string>();
      const sharedWorkspaces = new Set<string>();
      for (const row of committed) {
        creatorIds.add(row.createdByUserId);
        if (row.workspaceId && row.visibility === 'public') sharedWorkspaces.add(row.workspaceId);
      }
      const memberLists = await Promise.all(
        [...sharedWorkspaces].map((workspaceId) => resolveRecipients({ db, workspaceId })),
      );
      const userIds = [...new Set([...creatorIds, ...memberLists.flat()])];
      if (userIds.length > 0) await notifyUsers(REALTIME_USER_TOPICS.tasks, userIds);
    }

    return unconfirmed;
  };

  const drain = async () => {
    try {
      while (due.size > 0) {
        const wait = Math.min(...[...due.values()].map((pending) => pending.dueAt)) - Date.now();
        if (wait > 0) await sleep(wait);
        const now = Date.now();
        const ready = [...due].filter(([, pending]) => pending.dueAt <= now);
        for (const [taskId] of ready) due.delete(taskId);
        if (ready.length === 0) continue;

        try {
          const unconfirmed = await send(ready);
          for (const [taskId, pending] of unconfirmed) {
            if (Date.now() < pending.deadlineAt)
              due.set(taskId, { ...pending, dueAt: Date.now() + TASK_NOTICE_RECHECK_MS });
          }
        } catch (error) {
          console.error('[TaskNotices] failed to announce changed tasks:', error);
          for (const [taskId, pending] of ready) {
            if (Date.now() < pending.deadlineAt)
              due.set(taskId, { ...pending, dueAt: Date.now() + TASK_NOTICE_RECHECK_MS });
          }
        }
      }
    } finally {
      sending = false;
    }
  };

  return (change) => {
    // Self-hosted without a gateway: nobody can hear it.
    if (!canNotifyUsers()) return;
    const now = Date.now();
    const previous = due.get(change.taskId);
    due.set(change.taskId, {
      deadlineAt: previous?.deadlineAt ?? now + TASK_NOTICE_COMMIT_TIMEOUT_MS,
      dueAt: now + TASK_NOTICE_SETTLE_MS,
      updatedAt: Math.max(previous?.updatedAt ?? 0, change.updatedAt),
    });
    if (sending) return;
    sending = true;
    afterUnscoped(drain);
  };
};
