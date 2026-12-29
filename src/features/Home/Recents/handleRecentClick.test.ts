// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { trackProductUsageEvent } from '@/libs/analytics/productUsageEvent';
import { useHomeStore } from '@/store/home';

import { handleRecentClick } from './handleRecentClick';

vi.mock('@/libs/analytics/productUsageEvent', () => ({ trackProductUsageEvent: vi.fn() }));

const page = { routePath: '/resource/page/docs_private', type: 'document' } as const;

describe('recent item navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useHomeStore.getState().openAllRecentsDrawer();
  });

  it.each(['drawer', 'drawer_search'] as const)('uncovers the page opened from %s', (source) => {
    handleRecentClick(new MouseEvent('click'), page, source, 2);

    expect(useHomeStore.getState().allRecentsDrawerOpen).toBe(false);
    expect(trackProductUsageEvent).toHaveBeenCalledExactlyOnceWith({
      name: 'home_recent_item_clicked',
      properties: {
        item_type: 'document',
        page_size: 10,
        position: 2,
        source,
        spm: `homepage.recents.${source}.clicked`,
      },
    });
  });

  it('keeps the drawer open when opening a link in a new tab', () => {
    handleRecentClick(new MouseEvent('click', { metaKey: true }), page, 'drawer', 12);
    expect(useHomeStore.getState().allRecentsDrawerOpen).toBe(true);
  });
});
