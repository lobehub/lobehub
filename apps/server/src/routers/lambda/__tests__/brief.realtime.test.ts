// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockNotifyUsers, model, service } = vi.hoisted(() => ({
  mockNotifyUsers: vi.fn(async () => {}),
  model: {
    create: vi.fn(async () => ({ id: 'brf_1' })),
    delete: vi.fn(async () => true),
    findById: vi.fn(async () => ({ id: 'brf_1' })),
    markRead: vi.fn(async () => ({ id: 'brf_1' })),
    resolveManyAsRead: vi.fn(async () => ['brf_1']),
  },
  service: {
    listUnresolved: vi.fn(async () => []),
    resolve: vi.fn(async () => ({ id: 'brf_1' })),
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
vi.mock('@/database/models/brief', () => ({
  BriefModel: vi.fn(function () {
    return model;
  }),
}));
vi.mock('@/server/services/brief', () => ({
  BriefService: vi.fn(function () {
    return service;
  }),
}));
vi.mock('../_helpers/goalBriefAction', () => ({ applyGoalBriefAction: vi.fn(async () => false) }));
vi.mock('@/server/services/user/notify', () => ({ notifyUsers: mockNotifyUsers }));

const { briefRouter } = await import('../brief');

const caller = () => briefRouter.createCaller({ serverDB: {}, userId: 'user-1' } as any);

describe('briefRouter.create card', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const create = (component: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    caller().create({
      summary: 's',
      surface: {
        operations: [
          {
            updateComponents: { components: [{ id: 'root', ...component }], surfaceId: 'rate' },
            version: '1.0',
          },
        ],
      },
      title: 't',
      type: 'insight',
      ...extra,
    } as any);
  const stat = { component: 'Stat', label: 'Failure rate', value: '4.2%' };

  it('stores the checked card in metadata.surface', async () => {
    await create(stat);
    expect(model.create).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { surface: expect.objectContaining({ surfaceId: 'rate' }) },
      }),
    );
    expect(model.create).toHaveBeenCalledWith(
      expect.not.objectContaining({ surface: expect.anything() }),
    );
  });

  it('refuses a card with an input as a bad request', async () => {
    await expect(
      create({ component: 'TextField', label: 'Reason', value: '' }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('remove TextField (root)'),
    });
    expect(model.create).not.toHaveBeenCalled();
  });

  it('stores noChange as info, without the card', async () => {
    await create(stat, { noChange: true, priority: 'normal' });
    expect(model.create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { noChange: true }, priority: 'info' }),
    );
  });
});

describe('briefRouter realtime notices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['create', () => caller().create({ summary: 's', title: 't', type: 'decision' })],
    ['resolve', () => caller().resolve({ id: 'brf_1' })],
    ['markRead', () => caller().markRead({ id: 'brf_1' })],
    ['delete', () => caller().delete({ id: 'brf_1' })],
    ['resolveManyAsRead', () => caller().resolveManyAsRead({ ids: ['brf_1'] })],
  ])("tells the user's open clients after %s", async (_name, call) => {
    await call();
    expect(mockNotifyUsers).toHaveBeenCalledWith('briefs', ['user-1']);
  });

  it('does not notify on reads', async () => {
    await caller().listUnresolved();
    expect(mockNotifyUsers).not.toHaveBeenCalled();
  });

  it('does not notify when the write fails', async () => {
    model.delete.mockResolvedValueOnce(false);
    await expect(caller().delete({ id: 'gone' })).rejects.toThrow('Brief not found');
    expect(mockNotifyUsers).not.toHaveBeenCalled();
  });
});
