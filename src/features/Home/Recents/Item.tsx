import type { RecentItem } from '@lobechat/types';
import { ActionIcon, DropdownMenu, Flexbox } from '@lobehub/ui';
import { MoreHorizontalIcon } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import NavItem from '@/features/NavPanel/components/NavItem';
import { useNavItemMetrics } from '@/features/NavPanel/density';
import { usePrefetchAgent } from '@/hooks/usePrefetchAgent';
import { usePrefetchPage } from '@/hooks/usePrefetchPage';
import { preloadRegisteredRoute } from '@/spa/router/routePreloadRegistry';

import { useRecentItemDropdownMenu } from './useDropdownMenu';

interface RecentListItemProps extends RecentItem {
  /** The row's conversation is the one open on the right. */
  active?: boolean;
}

const RecentListItem = memo<RecentListItemProps>(({ active, ...item }) => {
  const { title, type, agentId, id } = item;
  const { t } = useTranslation('common');
  // No icon, but keep its column: titles line up with the icon rows above.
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

  const { dropdownMenu } = useRecentItemDropdownMenu(item);

  return (
    <Flexbox style={{ position: 'relative' }}>
      <NavItem
        active={active}
        contextMenuItems={dropdownMenu}
        style={{ paddingInlineStart: titleInset }}
        title={title}
        actions={
          <DropdownMenu items={dropdownMenu()}>
            <ActionIcon
              aria-label={t('more')}
              icon={MoreHorizontalIcon}
              size={'small'}
              style={{ flex: 'none' }}
            />
          </DropdownMenu>
        }
        onMouseEnter={handleMouseEnter}
      />
    </Flexbox>
  );
});

export default RecentListItem;
