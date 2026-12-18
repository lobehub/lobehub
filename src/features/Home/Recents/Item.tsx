import type { RecentItem } from '@lobechat/types';
import { ActionIcon, cssVar, DropdownMenu, Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { FileTextIcon, MessageCircleTextIcon, MoreHorizontalIcon } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import NavItem from '@/features/NavPanel/components/NavItem';
import { usePrefetchAgent } from '@/hooks/usePrefetchAgent';
import { usePrefetchPage } from '@/hooks/usePrefetchPage';
import { preloadRegisteredRoute } from '@/spa/router/routePreloadRegistry';

import { useRecentItemDropdownMenu } from './useDropdownMenu';

/** Same size as the Favorites row icons above. */
const ICON_SIZE = 16;

interface RecentListItemProps extends RecentItem {
  /** The row's conversation is the one open on the right. */
  active?: boolean;
}

const RecentListItem = memo<RecentListItemProps>(({ active, ...item }) => {
  const { title, type, agentId, id } = item;
  const { t } = useTranslation('common');
  const agentMeta = useAgentDisplayMeta(type === 'topic' ? agentId : undefined, {
    fallbackToDefault: false,
  });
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

  const iconNode = (
    <Icon
      icon={type === 'topic' ? MessageCircleTextIcon : FileTextIcon}
      size={ICON_SIZE}
      style={{ color: cssVar.colorTextDescription }}
    />
  );

  return (
    <Flexbox style={{ position: 'relative' }}>
      <NavItem
        active={active}
        contextMenuItems={dropdownMenu}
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
        icon={
          type === 'topic' && agentMeta?.title ? (
            <Tooltip title={agentMeta.title}>
              <span style={{ display: 'inline-flex' }}>{iconNode}</span>
            </Tooltip>
          ) : (
            iconNode
          )
        }
        onMouseEnter={handleMouseEnter}
      />
    </Flexbox>
  );
});

export default RecentListItem;
