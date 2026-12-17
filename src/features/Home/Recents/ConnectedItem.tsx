import { memo } from 'react';

import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useHomeStore } from '@/store/home';
import { homeRecentSelectors } from '@/store/home/selectors';
import type { RecentEntityRef } from '@/store/home/slices/recent/initialState';

import { handleRecentClick, type RecentClickSource } from './handleRecentClick';
import RecentListItem from './Item';

interface ConnectedItemProps {
  itemRef: RecentEntityRef;
  position: number;
  queryKey: string;
  source: RecentClickSource;
}

const ConnectedItem = memo<ConnectedItemProps>(({ itemRef, position, queryKey, source }) => {
  const item = useHomeStore(homeRecentSelectors.item(queryKey, itemRef));
  if (!item || item.type === 'task') return null;

  return (
    <WorkspaceLink
      style={{ color: 'inherit', textDecoration: 'none' }}
      to={item.routePath}
      onClick={(event) => handleRecentClick(event.nativeEvent, item, source, position)}
    >
      <RecentListItem {...item} />
    </WorkspaceLink>
  );
});

ConnectedItem.displayName = 'ConnectedRecentItem';

export default ConnectedItem;
