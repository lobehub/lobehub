import { describe, expect, it } from 'vitest';

import { createStore } from '.';
import { selectors } from './selectors';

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
