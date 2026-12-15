import { beforeEach, describe, expect, it, vi } from 'vitest';

import { trashService } from './trash';

const { mockEmptyTrash, mockNotifyStorageUsageChanged, mockPurge } = vi.hoisted(() => ({
  mockEmptyTrash: vi.fn(),
  mockNotifyStorageUsageChanged: vi.fn(),
  mockPurge: vi.fn(),
}));

vi.mock('@/business/client/onStorageUsageChanged', () => ({
  notifyStorageUsageChanged: mockNotifyStorageUsageChanged,
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    trash: {
      emptyTrash: { mutate: mockEmptyTrash },
      purge: { mutate: mockPurge },
    },
  },
}));

describe('TrashService storage usage notification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('notifies storage usage listeners only when purge deletes at least one root', async () => {
    mockPurge.mockResolvedValueOnce({ blocked: ['t1'], purged: 0 });
    await trashService.purge(['t1']);
    expect(mockNotifyStorageUsageChanged).not.toHaveBeenCalled();

    mockPurge.mockResolvedValueOnce({ blocked: [], purged: 2 });
    await trashService.purge(['t1', 't2']);
    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(1);
  });

  it('does not notify per batch in emptyTrash (sweep-level notification lives in the store)', async () => {
    mockEmptyTrash.mockResolvedValueOnce({ blocked: 0, hasMore: true, purged: 50 });

    const outcome = await trashService.emptyTrash({}, 'ws_1');

    expect(outcome).toEqual({ blocked: 0, hasMore: true, purged: 50 });
    expect(mockNotifyStorageUsageChanged).not.toHaveBeenCalled();
  });
});
