import { describe, expect, it } from 'vitest';

import { createStore } from '.';
import { selectors } from './selectors';

describe('PageEditor selectors - roomBodyShown', () => {
  it('shows the room body once it reached the editor', () => {
    const store = createStore();
    store.setState({ collab: { access: 'edit', bodyReady: true, pending: 0, status: 'synced' } });
    expect(selectors.roomBodyShown(store.getState())).toBe(true);
  });

  it('keeps the stored body while the room syncs', () => {
    const store = createStore();
    store.setState({ collab: { access: 'edit', pending: 0, status: 'connecting' } });
    expect(selectors.roomBodyShown(store.getState())).toBe(false);
  });

  // The room editor is empty then: showing it read "Couldn't sync" over a blank page.
  it('keeps the stored body when the room fails before its body arrived', () => {
    const store = createStore();
    store.setState({ collab: { access: 'edit', pending: 0, status: 'error' } });
    expect(selectors.roomBodyShown(store.getState())).toBe(false);
  });

  it('keeps the room body when the room fails later', () => {
    const store = createStore();
    store.setState({ collab: { access: 'edit', bodyReady: true, pending: 0, status: 'error' } });
    expect(selectors.roomBodyShown(store.getState())).toBe(true);
  });
});

describe('PageEditor selectors - roomNotSynced', () => {
  it('is false for a page outside a room', () => {
    expect(selectors.roomNotSynced(createStore().getState())).toBe(false);
  });

  it.each(['connecting', 'offline', 'error'] as const)('is true while the room is %s', (status) => {
    const store = createStore();
    store.setState({ collab: { access: 'edit', pending: 0, status } });
    expect(selectors.roomNotSynced(store.getState())).toBe(true);
  });

  it('is false once the room is synced', () => {
    const store = createStore();
    store.setState({ collab: { access: 'edit', pending: 0, status: 'synced' } });
    expect(selectors.roomNotSynced(store.getState())).toBe(false);
  });
});
