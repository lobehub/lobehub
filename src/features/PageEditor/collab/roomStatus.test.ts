import { describe, expect, it, vi } from 'vitest';

import type { PageCollabState } from '../store/initialState';
import { applyRoomStatus, resolveRoomRefusal } from './roomStatus';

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

  it('keeps a page that filled up after joining read-only', () => {
    expect(resolveRoomRefusal({ joined: true, largeDocument: true, reason: 'too_large' })).toBe(
      'read_only',
    );
  });

  it('keeps a deleted page read-only', () => {
    expect(resolveRoomRefusal({ joined: false, largeDocument: true, reason: 'deleted' })).toBe(
      'read_only',
    );
  });
});
