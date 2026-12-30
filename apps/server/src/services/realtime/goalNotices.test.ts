// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const notifyUsers = vi.hoisted(() => vi.fn(async () => {}));
const gateway = vi.hoisted(() => ({ configured: true }));
vi.mock('@/server/services/user/notify', () => ({
  canNotifyUsers: () => gateway.configured,
  notifyUsers,
}));

const scheduled = vi.hoisted(() => [] as Array<Promise<unknown>>);
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  after: (work: () => Promise<unknown> | unknown) => {
    scheduled.push(Promise.resolve().then(work));
  },
}));

const { createGoalNoticeSender, GOAL_NOTICE_SETTLE_MS } = await import('./goalNotices');

interface GoalRow {
  id: string;
  userId: string;
  visibility: 'private' | 'public';
  workspaceId: string | null;
}

/**
 * A drizzle-shaped db: the first `where` of a read answers goal rows, a workspace member read
 * answers `members`.
 */
const fakeDb = (goals: GoalRow[], members: string[] = []) => {
  const goalReads: unknown[] = [];
  const db = {
    select: (fields: Record<string, unknown>) => ({
      from: () => ({
        where: async (where: unknown) => {
          if ('visibility' in fields) {
            goalReads.push(where);
            return goals;
          }
          return members.map((userId) => ({ userId }));
        },
      }),
    }),
  };
  return { db: db as never, goalReads };
};

/** Advance the clock; the send loop's reads and notify settle on the way. */
const settle = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe('createGoalNoticeSender', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    gateway.configured = true;
    notifyUsers.mockClear();
    scheduled.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits until the goal stops changing, then sends one notice for the burst', async () => {
    const { db } = fakeDb([
      { id: 'goal-1', userId: 'owner', visibility: 'private', workspaceId: null },
    ]);
    const announce = createGoalNoticeSender({ getDB: async () => db });

    announce('goal-1');
    await settle(GOAL_NOTICE_SETTLE_MS / 2);
    announce('goal-1');
    await settle(GOAL_NOTICE_SETTLE_MS - 1);
    // The second write restarted the wait: its transaction may not have landed yet.
    expect(notifyUsers).not.toHaveBeenCalled();

    await settle(1);
    expect(notifyUsers).toHaveBeenCalledTimes(1);
    expect(notifyUsers).toHaveBeenCalledWith('goals', ['owner']);
  });

  it.each([
    ['public', ['member-c', 'owner']],
    ['private', ['owner']],
  ] as const)('tells the readers of a %s workspace goal', async (visibility, expected) => {
    const { db } = fakeDb(
      [{ id: 'goal-1', userId: 'owner', visibility, workspaceId: 'ws-1' }],
      ['owner', 'member-c'],
    );
    const announce = createGoalNoticeSender({ getDB: async () => db });

    announce('goal-1');
    await settle(GOAL_NOTICE_SETTLE_MS);

    const [, userIds] = notifyUsers.mock.calls[0] as unknown as [string, string[]];
    expect([...userIds].sort()).toEqual(expected);
  });

  it('folds goals that changed together into one notice', async () => {
    const { db } = fakeDb([
      { id: 'goal-1', userId: 'owner-a', visibility: 'private', workspaceId: null },
      { id: 'goal-2', userId: 'owner-b', visibility: 'private', workspaceId: null },
    ]);
    const announce = createGoalNoticeSender({ getDB: async () => db });

    announce('goal-1');
    announce('goal-2');
    await settle(GOAL_NOTICE_SETTLE_MS);

    expect(notifyUsers).toHaveBeenCalledTimes(1);
    expect(notifyUsers).toHaveBeenCalledWith('goals', ['owner-a', 'owner-b']);
  });

  it('sends a goal that changes during a send on the next round', async () => {
    const { db } = fakeDb([
      { id: 'goal-1', userId: 'owner', visibility: 'private', workspaceId: null },
    ]);
    const announce = createGoalNoticeSender({ getDB: async () => db });

    announce('goal-1');
    await settle(GOAL_NOTICE_SETTLE_MS);
    announce('goal-1');
    await settle(GOAL_NOTICE_SETTLE_MS);

    expect(notifyUsers).toHaveBeenCalledTimes(2);
  });

  it('skips the bookkeeping when no gateway can deliver it', async () => {
    gateway.configured = false;
    const { db, goalReads } = fakeDb([]);
    const announce = createGoalNoticeSender({ getDB: async () => db });

    announce('goal-1');
    await settle(GOAL_NOTICE_SETTLE_MS);

    expect(goalReads).toEqual([]);
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it('reports a failed send and keeps announcing later changes', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = fakeDb([
      { id: 'goal-1', userId: 'owner', visibility: 'private', workspaceId: null },
    ]);
    notifyUsers.mockRejectedValueOnce(new Error('gateway down'));
    const announce = createGoalNoticeSender({ getDB: async () => db });

    announce('goal-1');
    await settle(GOAL_NOTICE_SETTLE_MS);
    expect(consoleError).toHaveBeenCalled();

    announce('goal-1');
    await settle(GOAL_NOTICE_SETTLE_MS);
    expect(notifyUsers).toHaveBeenCalledTimes(2);
  });
});
