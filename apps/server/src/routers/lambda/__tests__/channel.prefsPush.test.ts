// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => {
  const { authedProcedure } = await import('@/libs/trpc/lambda');
  return { ...(await importOriginal<object>()), wsExternalCompatProcedure: authedProcedure };
});

vi.mock('@/server/featureFlags', () => ({
  getServerFeatureFlagsStateFromRuntimeConfig: vi.fn(async () => ({ enableChannels: true })),
}));

const { order, service } = vi.hoisted(() => {
  const order: string[] = [];
  const write =
    (name: string) =>
    async (..._args: unknown[]) => {
      order.push(name);
      return { name };
    };
  return {
    order,
    service: {
      moveToSection: vi.fn(write('moveToSection')),
      prefsChanged: vi.fn(() => order.push('prefsChanged')),
      repository: {
        list: vi.fn(write('list')),
        markRead: vi.fn(write('markRead')),
        sections: {
          create: vi.fn(write('sections.create')),
          list: vi.fn(write('sections.list')),
          remove: vi.fn(write('sections.remove')),
          reorder: vi.fn(write('sections.reorder')),
          update: vi.fn(write('sections.update')),
        },
        setHidden: vi.fn(write('setHidden')),
        setNotificationsMuted: vi.fn(write('setNotificationsMuted')),
      },
      setPinned: vi.fn(write('setPinned')),
    },
  };
});

vi.mock('@/server/services/channel/ChannelService', () => ({
  ChannelService: vi.fn(function () {
    return service;
  }),
}));

const { channelRouter } = await import('../channel');

const channelId = 'chn_abcdefghijkl';
const sectionId = '3f2b1c4d-5e6f-4a1b-8c9d-0e1f2a3b4c5d';

describe('channelRouter list settings push', () => {
  const caller = channelRouter.createCaller({ userId: 'user-1' } as any);

  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
  });

  it.each([
    ['markRead', () => caller.markRead({ channelId, sequence: 3 }), 'markRead'],
    [
      'setNotificationsMuted',
      () => caller.setNotificationsMuted({ channelId, muted: true }),
      'setNotificationsMuted',
    ],
    ['setPinned', () => caller.setPinned({ channelId, pinned: true }), 'setPinned'],
    ['moveToSection', () => caller.moveToSection({ channelId, sectionId }), 'moveToSection'],
    ['setHidden', () => caller.setHidden({ channelId, hidden: true }), 'setHidden'],
    ['createSection', () => caller.createSection({ name: 'Work' }), 'sections.create'],
    [
      'updateSection',
      () => caller.updateSection({ id: sectionId, value: { collapsed: true } }),
      'sections.update',
    ],
    ['reorderSections', () => caller.reorderSections({ ids: [sectionId] }), 'sections.reorder'],
    ['removeSection', () => caller.removeSection({ id: sectionId }), 'sections.remove'],
  ])('tells the user’s other clients after %s is written', async (_name, call, write) => {
    await call();
    expect(order).toEqual([write, 'prefsChanged']);
  });

  it('does not announce a write that failed', async () => {
    service.setPinned.mockRejectedValueOnce(new Error('NOT_FOUND'));
    await expect(caller.setPinned({ channelId, pinned: true })).rejects.toThrow();
    expect(service.prefsChanged).not.toHaveBeenCalled();
  });

  it('leaves reads alone', async () => {
    await caller.list();
    await caller.listSections();
    expect(service.prefsChanged).not.toHaveBeenCalled();
  });
});
