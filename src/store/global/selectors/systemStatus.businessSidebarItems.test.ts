import { merge } from '@lobechat/utils';
import { describe, expect, it, vi } from 'vitest';

import { type GlobalState, initialState } from '../initialState';
import { DEFAULT_SIDEBAR_ITEMS, systemStatusSelectors } from './systemStatus';

vi.mock('@/business/client/businessSidebarItems', () => ({
  BUSINESS_SIDEBAR_ITEMS: [
    { defaultPlacement: 'start', id: 'companion' },
    { defaultPlacement: 'end', hiddenByDefault: true, id: 'addon' },
  ],
}));

describe('systemStatusSelectors business sidebar items', () => {
  it('places start-aligned business items at the front of DEFAULT_SIDEBAR_ITEMS', () => {
    expect(DEFAULT_SIDEBAR_ITEMS[0]).toBe('companion');
    expect(DEFAULT_SIDEBAR_ITEMS.indexOf('addon')).toBeGreaterThan(
      DEFAULT_SIDEBAR_ITEMS.indexOf('community'),
    );
    expect(DEFAULT_SIDEBAR_ITEMS.indexOf('addon')).toBeLessThan(
      DEFAULT_SIDEBAR_ITEMS.indexOf('favorites'),
    );
  });

  it('backfills missing start-aligned business items at the front of a persisted layout', () => {
    const state: GlobalState = merge(initialState, {
      status: {
        sidebarItems: [
          'tasks',
          'resource',
          'community',
          'favorites',
          'project',
          'agent',
          'channels',
          'recents',
          '__spacer__',
          '__recents_last__',
        ],
      },
    });

    const items = systemStatusSelectors.sidebarItems(null)(state);
    expect(items[0]).toBe('companion');
    expect(items[1]).toBe('tasks');
  });

  it('preserves a user-chosen position once the business item is already in sidebarItems', () => {
    const state: GlobalState = merge(initialState, {
      status: {
        sidebarItems: [
          'tasks',
          'resource',
          'companion',
          'community',
          'favorites',
          'project',
          'agent',
          'channels',
          'recents',
          '__spacer__',
          '__recents_last__',
        ],
      },
    });

    const items = systemStatusSelectors.sidebarItems(null)(state);
    expect(items.indexOf('companion')).toBe(2);
  });

  it('hides hiddenByDefault business items until the user turns them on', () => {
    const hidden = systemStatusSelectors.hiddenSidebarSections(null)(initialState);
    expect(hidden).toContain('addon');
    expect(hidden).not.toContain('companion');
  });
});
