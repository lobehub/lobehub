import { memo } from 'react';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { toFavoritePath } from '@/features/Favorites/path';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useHomeStore } from '@/store/home';
import { homeRecentSelectors } from '@/store/home/selectors';
import type { RecentEntityRef } from '@/store/home/slices/recent/initialState';

import { handleRecentClick, type RecentClickSource } from './handleRecentClick';
import RecentListItem from './Item';
import { getRecentHref, getRouteTopicId } from './recentHref';

interface ConnectedItemProps {
  itemRef: RecentEntityRef;
  position: number;
  queryKey: string;
  source: RecentClickSource;
}

const ConnectedItem = memo<ConnectedItemProps>(({ itemRef, position, queryKey, source }) => {
  const item = useHomeStore(homeRecentSelectors.item(queryKey, itemRef));
  const { pathname } = useActiveLocation();
  const routeTopicId = getRouteTopicId(toFavoritePath(pathname, useActiveWorkspaceSlug()));
  if (!item || item.type === 'task') return null;

  return (
    <WorkspaceLink
      style={{ color: 'inherit', textDecoration: 'none' }}
      to={getRecentHref(item)}
      onClick={(event) => handleRecentClick(event.nativeEvent, item, source, position)}
    >
      <RecentListItem {...item} active={item.type === 'topic' && item.id === routeTopicId} />
    </WorkspaceLink>
  );
});

ConnectedItem.displayName = 'ConnectedRecentItem';

export default ConnectedItem;
