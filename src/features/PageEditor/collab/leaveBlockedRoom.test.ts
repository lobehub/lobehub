import { beforeEach, describe, expect, it, vi } from 'vitest';

import { leaveBlockedRoom } from './leaveBlockedRoom';

const { markRoomTooLarge, serviceLeave, setDocumentSize } = vi.hoisted(() => ({
  markRoomTooLarge: vi.fn(),
  serviceLeave: vi.fn(),
  setDocumentSize: vi.fn(),
}));

vi.mock('@/services/document', () => ({ documentService: { leaveBlockedRoom: serviceLeave } }));
vi.mock('@/store/document', () => ({
  useDocumentStore: { getState: () => ({ setDocumentSize }) },
}));
vi.mock('./roomFallback', () => ({ markRoomTooLarge }));

describe('leaveBlockedRoom', () => {
  beforeEach(() => vi.clearAllMocks());

  // The room tells every member too; this one does not wait for the message.
  it('moves the page to single-writer editing once the room is dropped', async () => {
    serviceLeave.mockResolvedValue({ dropped: true });

    await expect(leaveBlockedRoom('doc_1')).resolves.toEqual({ dropped: true });

    expect(serviceLeave).toHaveBeenCalledWith('doc_1');
    expect(markRoomTooLarge).toHaveBeenCalledWith('doc_1');
  });

  // A plan upgrade or a trim lifted the block: the room stays, writable again.
  it('stays in a room that is no longer blocked and shows its size', async () => {
    const size = { bodyBytes: 500_000, limit: 5_242_880, plan: 'plus', state: 'ok' as const };
    serviceLeave.mockResolvedValue({ dropped: false, size });

    await expect(leaveBlockedRoom('doc_1')).resolves.toEqual({ dropped: false, size });

    expect(markRoomTooLarge).not.toHaveBeenCalled();
    expect(setDocumentSize).toHaveBeenCalledWith('doc_1', size);
  });
});
