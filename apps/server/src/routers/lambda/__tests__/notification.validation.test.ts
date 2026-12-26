// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { model } = vi.hoisted(() => ({
  model: {
    archive: vi.fn(async () => ({})),
    list: vi.fn(async () => []),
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
vi.mock('@/server/services/user/notify', () => ({ notifyUsers: vi.fn(async () => {}) }));

const { notificationRouter } = await import('../notification');

const caller = () => notificationRouter.createCaller({ serverDB: {}, userId: 'user-1' } as any);

/** A well-formed id that matches no row: the model decides what happens, as before. */
const NOTIFICATION_ID = '3f1c2b9e-6d4a-4f7b-9a1e-2c5d8e7f0a12';

const MALFORMED_IDS: [label: string, id: string][] = [
  ['an empty string', ''],
  ['a non-uuid word', 'not-a-uuid'],
  ['a uuid with a trailing quote', `${NOTIFICATION_ID}'`],
  ['a string with a NUL byte', `${NOTIFICATION_ID.slice(0, 8)}\u0000${NOTIFICATION_ID.slice(9)}`],
  ['an overlong string', 'a'.repeat(10_000)],
];

const expectBadRequest = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(TRPCError);
  expect((error as TRPCError).code).toBe('BAD_REQUEST');
};

describe('notificationRouter id validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe.each(MALFORMED_IDS)('rejects %s as BAD_REQUEST', (_label, id) => {
    it('archive', async () => {
      await expectBadRequest(caller().archive({ id }));
      expect(model.archive).not.toHaveBeenCalled();
    });

    it('markAsRead', async () => {
      await expectBadRequest(caller().markAsRead({ ids: [NOTIFICATION_ID, id] }));
      expect(model.markAsRead).not.toHaveBeenCalled();
    });

    it('list cursor', async () => {
      await expectBadRequest(caller().list({ cursor: id }));
      expect(model.list).not.toHaveBeenCalled();
    });
  });

  it('rejects an oversized markAsRead batch', async () => {
    await expectBadRequest(
      caller().markAsRead({ ids: Array.from({ length: 101 }, () => NOTIFICATION_ID) }),
    );
    expect(model.markAsRead).not.toHaveBeenCalled();
  });

  it('rejects a list category with a NUL byte or an overlong one', async () => {
    await expectBadRequest(caller().list({ category: 'agent\u0000' }));
    await expectBadRequest(caller().list({ category: 'a'.repeat(65) }));
    expect(model.list).not.toHaveBeenCalled();
  });

  it('passes well-formed ids through to the model unchanged', async () => {
    const upper = NOTIFICATION_ID.toUpperCase();

    await caller().archive({ id: NOTIFICATION_ID });
    expect(model.archive).toHaveBeenCalledWith(NOTIFICATION_ID);

    await caller().markAsRead({ ids: [NOTIFICATION_ID, upper] });
    expect(model.markAsRead).toHaveBeenCalledWith([NOTIFICATION_ID, upper]);

    await caller().list({ category: 'agent', cursor: NOTIFICATION_ID });
    expect(model.list).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'agent', cursor: NOTIFICATION_ID }),
    );
  });
});
