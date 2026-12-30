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
  afterUnscoped: (work: () => Promise<unknown> | unknown) => {
    scheduled.push(Promise.resolve().then(work));
  },
}));

const { createTaskNoticeSender, TASK_NOTICE_RECHECK_MS, TASK_NOTICE_SETTLE_MS } =
  await import('./taskNotices');

const UPDATED_AT = 1_800_000_000_000;

interface TaskRow {
  createdByUserId: string;
  id: string;
  updatedAt: Date;
  visibility: 'private' | 'public';
  workspaceId: string | null;
}

const task = (id: string, overrides: Partial<TaskRow> = {}): TaskRow => ({
  createdByUserId: 'owner',
  id,
  updatedAt: new Date(UPDATED_AT),
  visibility: 'private',
  workspaceId: null,
  ...overrides,
});

const fakeDb = (tasks: TaskRow[], members: string[] = []) => {
  const taskReads: unknown[] = [];
  const memberReads: unknown[] = [];
  const db = {
    select: (fields: Record<string, unknown>) => ({
      from: () => ({
        where: async (where: unknown) => {
          if ('visibility' in fields) {
            taskReads.push(where);
            return tasks;
          }
          memberReads.push(where);
          return members.map((userId) => ({ userId }));
        },
      }),
    }),
  };
  return { db: db as never, memberReads, taskReads };
};

const settle = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

const announceTask = (
  announce: ReturnType<typeof createTaskNoticeSender>,
  taskId: string,
  updatedAt = UPDATED_AT,
) => announce({ taskId, updatedAt });

describe('createTaskNoticeSender', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    gateway.configured = true;
    notifyUsers.mockClear();
    scheduled.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits until the task stops changing, then sends one notice for the burst', async () => {
    const { db } = fakeDb([task('task-1')]);
    const announce = createTaskNoticeSender({ getDB: async () => db });

    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS / 2);
    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS - 1);
    expect(notifyUsers).not.toHaveBeenCalled();

    await settle(1);
    expect(notifyUsers).toHaveBeenCalledTimes(1);
    expect(notifyUsers).toHaveBeenCalledWith('tasks', ['owner']);
  });

  it.each([
    ['public', ['member-c', 'owner']],
    ['private', ['owner']],
  ] as const)('tells the readers of a %s workspace task', async (visibility, expected) => {
    const { db } = fakeDb(
      [task('task-1', { visibility, workspaceId: 'ws-1' })],
      ['owner', 'member-c'],
    );
    const announce = createTaskNoticeSender({ getDB: async () => db });

    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS);

    const [, userIds] = notifyUsers.mock.calls[0] as unknown as [string, string[]];
    expect([...userIds].sort()).toEqual(expected);
  });

  it('resolves a shared workspace once for a batch of tasks', async () => {
    const { db, memberReads } = fakeDb(
      [
        task('task-1', { visibility: 'public', workspaceId: 'ws-1' }),
        task('task-2', { visibility: 'public', workspaceId: 'ws-1' }),
      ],
      ['owner', 'member-c'],
    );
    const announce = createTaskNoticeSender({ getDB: async () => db });

    announceTask(announce, 'task-1');
    announceTask(announce, 'task-2');
    await settle(TASK_NOTICE_SETTLE_MS);

    expect(memberReads).toHaveLength(1);
    expect(notifyUsers).toHaveBeenCalledWith('tasks', ['owner', 'member-c']);
  });

  it('folds tasks that changed together into one notice', async () => {
    const { db } = fakeDb([
      task('task-1', { createdByUserId: 'owner-a' }),
      task('task-2', { createdByUserId: 'owner-b' }),
    ]);
    const announce = createTaskNoticeSender({ getDB: async () => db });

    announceTask(announce, 'task-1');
    announceTask(announce, 'task-2');
    await settle(TASK_NOTICE_SETTLE_MS);

    expect(notifyUsers).toHaveBeenCalledTimes(1);
    expect(notifyUsers).toHaveBeenCalledWith('tasks', ['owner-a', 'owner-b']);
  });

  it('sends a task that changes during a send on the next round', async () => {
    const { db } = fakeDb([task('task-1')]);
    const announce = createTaskNoticeSender({ getDB: async () => db });

    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS);
    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS);

    expect(notifyUsers).toHaveBeenCalledTimes(2);
  });

  it('waits until the announced write is visible before notifying', async () => {
    const row = task('task-1', { updatedAt: new Date(UPDATED_AT - 5000) });
    const { db } = fakeDb([row]);
    const announce = createTaskNoticeSender({ getDB: async () => db });

    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS);
    expect(notifyUsers).not.toHaveBeenCalled();

    row.updatedAt = new Date(UPDATED_AT);
    await settle(TASK_NOTICE_RECHECK_MS);
    expect(notifyUsers).toHaveBeenCalledWith('tasks', ['owner']);
  });

  it('skips the bookkeeping when no gateway can deliver it', async () => {
    gateway.configured = false;
    const { db, taskReads } = fakeDb([]);
    const announce = createTaskNoticeSender({ getDB: async () => db });

    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS);

    expect(taskReads).toEqual([]);
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it('reports a failed send and keeps announcing later changes', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = fakeDb([task('task-1')]);
    notifyUsers.mockRejectedValueOnce(new Error('gateway down'));
    const announce = createTaskNoticeSender({ getDB: async () => db });

    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS);
    expect(consoleError).toHaveBeenCalled();

    announceTask(announce, 'task-1');
    await settle(TASK_NOTICE_SETTLE_MS);
    expect(notifyUsers).toHaveBeenCalledTimes(2);
  });
});
