import { toast } from '@lobehub/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PageCollabState } from '../store/initialState';
import { dropOutgrownRoom } from './dropOutgrownRoom';
import { leaveBlockedRoom } from './leaveBlockedRoom';
import { keepOfflineEdits, takeOfflineEdits } from './offlineEdits';

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { error: vi.fn() },
}));
vi.mock('i18next', () => ({ t: (key: string) => key }));
vi.mock('./leaveBlockedRoom', () => ({ leaveBlockedRoom: vi.fn() }));

const page = (collab: Partial<PageCollabState> = {}) => {
  let state = { access: 'edit', pending: 0, status: 'synced', ...collab } as PageCollabState;
  return {
    getCollab: () => state,
    setCollab: vi.fn((next: Partial<PageCollabState>) => {
      state = { ...state, ...next };
    }),
    get state() {
      return state;
    },
  };
};

const keepEdit = () =>
  keepOfflineEdits('doc-1', { getDocument: () => ({ root: { children: [] } }) } as any, 1);

describe('dropOutgrownRoom', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    takeOfflineEdits('doc-1');
  });

  it('is read-only while the room is dropped, then the page reopens on its stored body', async () => {
    vi.mocked(leaveBlockedRoom).mockResolvedValue({ dropped: true });
    const target = page();

    const leaving = dropOutgrownRoom('doc-1', target);
    expect(target.state.leavingRoom).toBe(true);
    await leaving;

    expect(leaveBlockedRoom).toHaveBeenCalledWith('doc-1');
    expect(target.state.blocked).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('asks once while a drop is under way', async () => {
    vi.mocked(leaveBlockedRoom).mockResolvedValue({ dropped: true });
    const target = page();

    await Promise.all([dropOutgrownRoom('doc-1', target), dropOutgrownRoom('doc-1', target)]);

    expect(leaveBlockedRoom).toHaveBeenCalledTimes(1);
  });

  // The room took edits again before the server got to it: the page stays in it,
  // and the refused edits it kept are not offered later on a stored body.
  it('stays in a room that is not blocked, writable', async () => {
    vi.mocked(leaveBlockedRoom).mockResolvedValue({ dropped: false });
    keepEdit();
    const target = page({ blocked: 'too_large', sizeBlocked: true });

    await dropOutgrownRoom('doc-1', target);

    expect(target.state).toMatchObject({ leavingRoom: false, sizeBlocked: false });
    expect(target.state.blocked).toBeUndefined();
    expect(takeOfflineEdits('doc-1')).toBeUndefined();
  });

  it('leaves a full room it could not drop read-only and says so', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    vi.mocked(leaveBlockedRoom).mockRejectedValue(new Error('ROOM_UNSAVED'));
    const target = page();

    await dropOutgrownRoom('doc-1', target);

    expect(target.state).toMatchObject({ blocked: 'too_large', leavingRoom: false });
    expect(toast.error).toHaveBeenCalledWith('pageEditor.sizeLimit.blocked.leaveRoomFailed');
  });

  it('keeps the size notice of a page past its plan limit it could not drop', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    vi.mocked(leaveBlockedRoom).mockRejectedValue(new Error('down'));
    const target = page({ sizeBlocked: true });

    await dropOutgrownRoom('doc-1', target);

    expect(target.state.blocked).toBeUndefined();
    expect(target.state).toMatchObject({ leavingRoom: false, sizeBlocked: true });
  });
});
