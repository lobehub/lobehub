// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockNotifyUsers, model } = vi.hoisted(() => ({
  mockNotifyUsers: vi.fn(async () => {}),
  model: {
    archive: vi.fn(async () => ({})),
    archiveAll: vi.fn(async () => ({})),
    list: vi.fn(async () => []),
    markAllAsRead: vi.fn(async () => ({})),
    markAsRead: vi.fn(async () => ({})),
  },
}));

vi.mock('@/business/server/trpc-middlewares/rbacPermission', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return { withScopedPermission: () => mod.trpc.middleware(async (opts: any) => opts.next()) };
});
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return { wsCompatProcedure: mod.trpc.procedure };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: opts.ctx }),
}));
vi.mock('@/database/models/notification', () => ({
  NotificationModel: vi.fn(function () {
    return model;
  }),
}));
vi.mock('@/server/services/user/notify', () => ({ notifyUsers: mockNotifyUsers }));

const { notificationRouter } = await import('../notification');

const NOTIFICATION_ID = '3f1c2b9e-6d4a-4f7b-9a1e-2c5d8e7f0a12';

const caller = () => notificationRouter.createCaller({ serverDB: {}, userId: 'user-1' } as any);

describe('notificationRouter realtime notices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['markAsRead', () => caller().markAsRead({ ids: [NOTIFICATION_ID] })],
    ['markAllAsRead', () => caller().markAllAsRead()],
    ['archive', () => caller().archive({ id: NOTIFICATION_ID })],
    ['archiveAll', () => caller().archiveAll()],
  ])("tells the user's other clients after %s", async (_name, call) => {
    await call();
    expect(mockNotifyUsers).toHaveBeenCalledWith('notifications', ['user-1']);
  });

  it('does not notify on reads', async () => {
    await caller().list({});
    expect(mockNotifyUsers).not.toHaveBeenCalled();
  });

  it('does not notify when the write fails', async () => {
    model.archive.mockRejectedValueOnce(new Error('db down'));
    await expect(caller().archive({ id: NOTIFICATION_ID })).rejects.toThrow('db down');
    expect(mockNotifyUsers).not.toHaveBeenCalled();
  });
});
