import type { RecentItem } from '@lobechat/types';

import { trackProductUsageEvent } from '@/libs/analytics/productUsageEvent';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useHomeStore } from '@/store/home';

export type RecentClickSource = 'sidebar' | 'drawer' | 'drawer_search';

export const handleRecentClick = (
  event: MouseEvent,
  item: Pick<RecentItem, 'routePath' | 'type'>,
  source: RecentClickSource,
  position: number,
) => {
  if (event.defaultPrevented) return;

  const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
  const home = useHomeStore.getState();
  if (home.allRecentsDrawerOpen && event.button === 0 && !modified) home.closeAllRecentsDrawer();

  void trackProductUsageEvent({
    name: 'home_recent_item_clicked',
    properties: {
      item_type: item.routePath.startsWith('/group/') ? 'group_topic' : item.type,
      page_size: systemStatusSelectors.recentPageSize(useGlobalStore.getState()),
      position,
      source,
      spm: `homepage.recents.${source}.clicked`,
    },
  });
};
