import type { RecentItem } from '@lobechat/types';
import { ActionIcon, cssVar, DropdownMenu, Flexbox, Icon } from '@lobehub/ui';
import { FileTextIcon, HashIcon, MoreHorizontalIcon } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import NavItem from '@/features/NavPanel/components/NavItem';
import { usePrefetchAgent } from '@/hooks/usePrefetchAgent';
import { usePrefetchPage } from '@/hooks/usePrefetchPage';

import { useRecentItemDropdownMenu } from './useDropdownMenu';

/** Same size as the Favorites row icons above. */
const ICON_SIZE = 16;

const RecentListItem = memo<RecentItem>((item) => {
  const { title, type, agentId, id } = item;
  const { t } = useTranslation('common');
  const prefetchAgent = usePrefetchAgent();
  const prefetchPage = usePrefetchPage();

  const handleMouseEnter = useCallback(() => {
    if (type === 'document') prefetchPage(id);
    else if (agentId) prefetchAgent(agentId);
  }, [type, agentId, id, prefetchAgent, prefetchPage]);

  const { dropdownMenu } = useRecentItemDropdownMenu(item);

  return (
    <Flexbox style={{ position: 'relative' }}>
      <NavItem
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
          <Icon
            icon={type === 'topic' ? HashIcon : FileTextIcon}
            size={ICON_SIZE}
            style={{ color: cssVar.colorTextDescription }}
          />
        }
        onMouseEnter={handleMouseEnter}
      />
    </Flexbox>
  );
});

export default RecentListItem;
