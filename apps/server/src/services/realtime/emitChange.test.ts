// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const notifyUsers = vi.hoisted(() => vi.fn(async () => {}));
const gateway = vi.hoisted(() => ({ configured: true }));
vi.mock('@/server/services/user/notify', () => ({
  canNotifyUsers: () => gateway.configured,
  notifyUsers,
}));

const scheduled = vi.hoisted(() => [] as Array<() => Promise<unknown> | unknown>);
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  after: (work: () => Promise<unknown> | unknown) => {
    scheduled.push(work);
  },
}));

const { emitChange } = await import('./emitChange');

const flush = async () => {
  for (const work of scheduled.splice(0)) await work();
};

/** A drizzle-shaped db whose member query answers `rows`. */
const fakeDb = (rows: Array<{ userId: string }> | Error) => {
  const where = vi.fn(async () => {
    if (rows instanceof Error) throw rows;
    return rows;
  });
  return { db: { select: () => ({ from: () => ({ where }) }) } as never, where };
};

describe('emitChange', () => {
  beforeEach(() => {
    gateway.configured = true;
    notifyUsers.mockClear();
    scheduled.length = 0;
  });

  it('notifies after the response, not during the write', async () => {
    emitChange('goals', { userIds: ['u1'] });
    expect(notifyUsers).not.toHaveBeenCalled();
    await flush();
    expect(notifyUsers).toHaveBeenCalledWith('goals', ['u1']);
  });

  it('drops empty and repeated user ids', async () => {
    emitChange('tasks', { userIds: ['u1', '', 'u2', 'u1'] });
    await flush();
    expect(notifyUsers).toHaveBeenCalledWith('tasks', ['u1', 'u2']);
  });

  it('skips the gateway when nobody is left to tell', async () => {
    emitChange('tasks', { userIds: [''] });
    await flush();
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it('tells every active member of a workspace, plus the extra ids', async () => {
    const { db, where } = fakeDb([{ userId: 'm1' }, { userId: 'm2' }]);
    emitChange('goals', { db, userIds: ['m1', 'x'], workspaceId: 'ws1' });
    await flush();
    expect(where).toHaveBeenCalledTimes(1);
    expect(notifyUsers).toHaveBeenCalledWith('goals', ['m1', 'm2', 'x']);
  });

  it('skips the member lookup when no gateway can deliver the notice', async () => {
    gateway.configured = false;
    const { db, where } = fakeDb([{ userId: 'm1' }]);
    emitChange('goals', { db, workspaceId: 'ws1' });
    await flush();
    expect(where).not.toHaveBeenCalled();
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it('lets a failed member lookup reach the after-response reporter instead of the caller', async () => {
    const { db } = fakeDb(new Error('db down'));
    expect(() => emitChange('goals', { db, workspaceId: 'ws1' })).not.toThrow();
    await expect(flush()).rejects.toThrow('db down');
    expect(notifyUsers).not.toHaveBeenCalled();
  });
});
