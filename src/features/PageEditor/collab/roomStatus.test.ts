import { describe, expect, it, vi } from 'vitest';

import type { PageCollabState } from '../store/initialState';
import {
  applyRoomRefusal,
  applyRoomSizeBlocked,
  applyRoomStatus,
  resolveRoomRefusal,
} from './roomStatus';

const target = (collab: Partial<PageCollabState>) => {
  let state = { access: 'edit', pending: 0, status: 'connecting', ...collab } as PageCollabState;
  return {
    getCollab: () => state,
    get state() {
      return state;
    },
    setCollab: vi.fn((next: Partial<PageCollabState>) => {
      state = { ...state, ...next };
    }),
    waitForBody: vi.fn(),
  };
};

describe('applyRoomStatus', () => {
  it('waits for the room body once the room synced', () => {
    const page = target({});
    applyRoomStatus('synced', page);

    expect(page.state.status).toBe('synced');
    expect(page.waitForBody).toHaveBeenCalledTimes(1);
  });

  it('reads "connecting" through a drop before the first sync', () => {
    const page = target({});
    applyRoomStatus('offline', page);

    expect(page.state.status).toBe('connecting');
  });

  it('shows a drop once the page was live', () => {
    const page = target({ status: 'synced' });
    applyRoomStatus('offline', page);

    expect(page.state.status).toBe('offline');
  });

  it('shows a failure at once', () => {
    const page = target({});
    applyRoomStatus('error', page);

    expect(page.state.status).toBe('error');
    expect(page.waitForBody).not.toHaveBeenCalled();
  });

  // A page over the room's size cap is read-only: its stored body is the page, and
  // swapping in the room's copy only rebuilds the same body a second time.
  it('keeps the stored body of a page the room refused before its body arrived', () => {
    const page = target({ blocked: 'too_large' });
    applyRoomStatus('synced', page);

    expect(page.state.status).toBe('synced');
    expect(page.waitForBody).not.toHaveBeenCalled();
  });

  it('keeps the room body of a page refused after it arrived', () => {
    const page = target({ blocked: 'too_large', bodyReady: true, status: 'offline' });
    applyRoomStatus('synced', page);

    expect(page.waitForBody).toHaveBeenCalledTimes(1);
  });
});

describe('resolveRoomRefusal', () => {
  // The room never held the page, so editing its stored body alone loses nothing.
  it('edits a page too large for a room alone when large documents are on', () => {
    expect(resolveRoomRefusal({ joined: false, largeDocument: true, reason: 'too_large' })).toBe(
      'single_writer',
    );
  });

  it('keeps the page read-only while large documents are off', () => {
    expect(resolveRoomRefusal({ joined: false, largeDocument: false, reason: 'too_large' })).toBe(
      'read_only',
    );
  });

  // Its members asked the room to drop it so they can trim the page alone.
  it('edits a page alone once its size-blocked room dropped it', () => {
    expect(
      resolveRoomRefusal({
        joined: true,
        largeDocument: true,
        reason: 'too_large',
        sizeBlocked: true,
      }),
    ).toBe('single_writer');
  });

  // Its edits live in the room: the room stores them, then every member goes on alone.
  it('drops a room that filled up after joining, so the page is edited alone', () => {
    expect(resolveRoomRefusal({ joined: true, largeDocument: true, reason: 'too_large' })).toBe(
      'drop_room',
    );
  });

  it('keeps a page that filled up after joining read-only while large documents are off', () => {
    expect(resolveRoomRefusal({ joined: true, largeDocument: false, reason: 'too_large' })).toBe(
      'read_only',
    );
  });

  it('keeps a deleted page read-only', () => {
    expect(resolveRoomRefusal({ joined: false, largeDocument: true, reason: 'deleted' })).toBe(
      'read_only',
    );
  });
});

describe('applyRoomRefusal', () => {
  const page = (collab: Partial<PageCollabState>, largeDocument = true) => {
    const calls: string[] = [];
    const state = target(collab);
    return {
      calls,
      state,
      target: {
        ...state,
        keepOfflineEdits: vi.fn(() => calls.push('keep')),
        largeDocument,
        dropRoom: vi.fn(() => calls.push('drop')),
        leaveRoom: vi.fn(() => calls.push('leave')),
        reopenOnStoredBody: vi.fn(() => calls.push('reopen')),
      },
    };
  };

  // Rejoining after a drop, the room refused the page: what this member typed
  // while away never reached the room, so it is kept before the page leaves.
  it('keeps the offline edits of a page refused while it rejoins, then leaves the room', () => {
    const { calls, target: t } = page({ bodyReady: true, status: 'connecting' });

    applyRoomRefusal('too_large', t);

    expect(calls).toEqual(['keep', 'leave']);
  });

  // What the blocked room holds unsaved is what the size limit refused: the page
  // reopens on the body the server stored, without keeping or reading them.
  it('reopens a dropped blocked room on its stored body, discarding the refused edits', () => {
    const { calls, target: t } = page({ sizeBlocked: true, status: 'synced' });

    applyRoomRefusal('too_large', t);

    expect(calls).toEqual(['reopen']);
  });

  // What this member typed and the room refused is the page too: kept, and offered
  // on the stored body once the room stored the rest and closed.
  it('keeps the refused edits of a room that filled up, then drops the room', () => {
    const { calls, state, target: t } = page({ status: 'synced' });

    applyRoomRefusal('too_large', t);

    expect(calls).toEqual(['keep', 'drop']);
    expect(state.state.blocked).toBeUndefined();
  });

  it('keeps a full room read-only while large documents are off', () => {
    const { calls, state, target: t } = page({ status: 'synced' }, false);

    applyRoomRefusal('too_large', t);

    expect(calls).toEqual([]);
    expect(state.state.blocked).toBe('too_large');
  });

  it('keeps the page read-only while large documents are off', () => {
    const { calls, state, target: t } = page({ status: 'connecting' }, false);

    applyRoomRefusal('too_large', t);

    expect(calls).toEqual([]);
    expect(state.state.blocked).toBe('too_large');
  });
});

describe('applyRoomSizeBlocked', () => {
  const page = (largeDocument = true) => {
    const state = target({ status: 'synced' });
    return { state, target: { ...state, dropRoom: vi.fn(), largeDocument } };
  };

  // Past the plan's limit the room takes no edit: the page leaves it at once to be
  // trimmed alone, without waiting for someone to ask.
  it('drops a room the size limit blocked', () => {
    const { state, target: t } = page();

    applyRoomSizeBlocked(true, t);

    expect(state.state.sizeBlocked).toBe(true);
    expect(t.dropRoom).toHaveBeenCalledTimes(1);
  });

  it('stays in a room that is no longer blocked', () => {
    const { state, target: t } = page();

    applyRoomSizeBlocked(false, t);

    expect(state.state.sizeBlocked).toBe(false);
    expect(t.dropRoom).not.toHaveBeenCalled();
  });

  it('keeps a blocked room read-only while large documents are off', () => {
    const { state, target: t } = page(false);

    applyRoomSizeBlocked(true, t);

    expect(state.state.sizeBlocked).toBe(true);
    expect(t.dropRoom).not.toHaveBeenCalled();
  });
});
