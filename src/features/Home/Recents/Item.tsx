import { ActionIcon, DropdownMenu, Flexbox, Tooltip } from '@lobehub/ui';
import { MoreHorizontalIcon } from 'lucide-react';
import { memo, type RefObject, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import UserAvatar from '@/components/UserAvatar';
import { useUserDisplayMeta } from '@/features/AgentTasks/shared/useUserDisplayMeta';
import NavItem from '@/features/NavPanel/components/NavItem';
import {
  type BuildMenuItems,
  useLazyMenuItems,
  usePublishMenuItems,
} from '@/features/NavPanel/components/useLazyMenuItems';
import { useNavItemMetrics } from '@/features/NavPanel/density';
import { usePrefetchAgent } from '@/hooks/usePrefetchAgent';
import { usePrefetchPage } from '@/hooks/usePrefetchPage';
import { preloadRegisteredRoute } from '@/spa/router/routePreloadRegistry';
import type { RecentRow } from '@/store/home/slices/recent/initialState';

import { useRecentDocumentMenu, useRecentTopicMenu } from './useDropdownMenu';

const AVATAR_SIZE = 20;

interface RecentListItemProps extends RecentRow {
  /** The row's conversation is the one open on the right. */
  active?: boolean;
}

interface MenuHostProps {
  builderRef: RefObject<BuildMenuItems | undefined>;
  item: RecentRow;
}

const TopicMenuHost = memo<MenuHostProps>(({ builderRef, item }) => {
  usePublishMenuItems(builderRef, useRecentTopicMenu(item));
  return null;
});

TopicMenuHost.displayName = 'RecentTopicMenuHost';

const DocumentMenuHost = memo<MenuHostProps>(({ builderRef, item }) => {
  usePublishMenuItems(builderRef, useRecentDocumentMenu(item));
  return null;
});

DocumentMenuHost.displayName = 'RecentDocumentMenuHost';

const RecentListItem = memo<RecentListItemProps>(({ active, creating, ...item }) => {
  const { title, type, agentId, id } = item;
  const { t } = useTranslation('common');
  // A workspace is shared, so its rows lead with who started the conversation.
  const isWorkspace = !!useActiveWorkspaceId();
  const sender = useUserDisplayMeta(isWorkspace ? item.userId : undefined);
  // Without an avatar, keep its column: titles line up with the icon rows above.
  const metrics = useNavItemMetrics();
  const titleInset = metrics.paddingInline + metrics.iconBox + metrics.gap;
  const prefetchAgent = usePrefetchAgent();
  const prefetchPage = usePrefetchPage();

  const handleMouseEnter = useCallback(() => {
    if (type === 'document') {
      prefetchPage(id);
      return;
    }
    if (agentId) prefetchAgent(agentId);
    if (type === 'topic') void preloadRegisteredRoute('topic');
  }, [type, agentId, id, prefetchAgent, prefetchPage]);

  const { arm, armed, builderRef, items } = useLazyMenuItems();
  const MenuHost = type === 'topic' ? TopicMenuHost : DocumentMenuHost;

  const avatar = sender && (
    <Tooltip title={sender.title}>
      <span style={{ display: 'inline-flex' }}>
        <UserAvatar
          avatar={sender.avatar}
          name={sender.title}
          shape={'circle'}
          size={AVATAR_SIZE}
          variant={'outlined'}
        />
      </span>
    </Tooltip>
  );

  return (
    <Flexbox style={{ position: 'relative' }} onFocus={arm} onPointerEnter={arm}>
      {armed && !creating && <MenuHost builderRef={builderRef} item={item} />}
      <NavItem
        active={active}
        contextMenuItems={creating ? undefined : items}
        icon={avatar}
        style={avatar ? undefined : { paddingInlineStart: titleInset }}
        title={title}
        actions={
          creating ? undefined : (
            <DropdownMenu items={items}>
              <ActionIcon
                aria-label={t('more')}
                icon={MoreHorizontalIcon}
                size={'small'}
                style={{ flex: 'none' }}
              />
            </DropdownMenu>
          )
        }
        onMouseEnter={handleMouseEnter}
      />
    </Flexbox>
  );
});

export default RecentListItem;
