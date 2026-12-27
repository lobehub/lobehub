import { type DropdownItem } from '@lobehub/ui';
import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionRoot,
  accordionStyles,
  AccordionTrigger,
  ActionIcon,
  ContextMenuTrigger,
  cx,
  DropdownMenu,
  Flexbox,
  Icon,
  Spin,
} from '@lobehub/ui';
import { Hash, LucideCheck, MoreHorizontalIcon, PlusIcon } from 'lucide-react';
import { memo, Suspense, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useSidebarSectionMenuItems } from '@/features/HomeSidebar/Body/useSidebarSectionMenuItems';
import SectionTitle, {
  sectionItemClassName,
  useSectionTriggerStyle,
} from '@/features/NavPanel/components/SectionTitle';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveTabKey } from '@/hooks/useActiveTabKey';
import { usePermission } from '@/hooks/usePermission';
import { useGlobalStore } from '@/store/global';
import { SidebarTabKey } from '@/store/global/initialState';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useHomeStore } from '@/store/home';
import { homeRecentSelectors } from '@/store/home/selectors';
import { createRecentQueryKey } from '@/store/home/slices/recent/initialState';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/slices/auth/selectors';

import { FOCUS_HOME_COMPOSER_STATE } from '../composerFocus';
import RecentsList from './List';

interface RecentsProps {
  itemKey: string;
}

const Recents = memo<RecentsProps>(({ itemKey }) => {
  const { t } = useTranslation(['common', 'topic']);
  const sectionTriggerStyle = useSectionTriggerStyle();
  const isLogin = useUserStore(authSelectors.isLogin);
  const recentPageSize = useGlobalStore(systemStatusSelectors.recentPageSize);
  const queryKey = createRecentQueryKey(recentPageSize + 1);
  const items = useHomeStore(homeRecentSelectors.query(queryKey));
  const useFetchRecents = useHomeStore((s) => s.useFetchRecents);
  const syncStatus = useFetchRecents(isLogin, recentPageSize);
  const refreshRecents = useHomeStore((s) => s.refreshRecents);
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
  const sectionMenuItems = useSidebarSectionMenuItems(itemKey);
  const navigate = useWorkspaceAwareNavigate();
  const isHome = useActiveTabKey() === SidebarTabKey.Home;
  const { allowed: canCreateTopic } = usePermission('create_content');

  // The conversations listed here belong to different agents, so a new one starts
  // at the Home composer, where the agent is picked.
  const handleNewTopic = useCallback(() => {
    // Already on Home: only the focus is needed, not another history entry.
    navigate('/', { replace: isHome, state: FOCUS_HOME_COMPOSER_STATE });
  }, [isHome, navigate]);

  const dropdownMenu = useMemo(() => {
    const pageSizeOptions = [5, 10, 15, 20];
    const pageSizeItems = pageSizeOptions.map((size) => ({
      icon: recentPageSize === size ? <Icon icon={LucideCheck} /> : <div />,
      key: `pageSize-${size}`,
      label: t('pageSizeItem', { count: size }),
      onClick: () => {
        updateSystemStatus({ recentPageSize: size });
      },
    }));

    return [
      {
        children: pageSizeItems,
        extra: recentPageSize,
        icon: <Icon icon={Hash} />,
        key: 'show',
        label: t('navPanel.show'),
      },
      ...sectionMenuItems,
    ] as DropdownItem[];
  }, [recentPageSize, updateSystemStatus, t, sectionMenuItems]);

  const expandedKeys = useMemo(() => [itemKey], [itemKey]);

  if (!isLogin) return null;
  if (items && items.length === 0) return null;

  // Always open: a root of its own pinned to this section, so the header looks
  // like its neighbours but never collapses.
  return (
    <AccordionRoot hideIndicator indicatorPlacement="inline" value={expandedKeys}>
      <AccordionItem className={sectionItemClassName} value={itemKey}>
        <ContextMenuTrigger items={dropdownMenu}>
          <AccordionHeader>
            <AccordionTrigger style={{ ...sectionTriggerStyle, cursor: 'default' }}>
              <Flexbox horizontal align="center" gap={4}>
                <SectionTitle>{t('recents')}</SectionTitle>
                {syncStatus.isValidating && items && <Spin size="small" variant="network" />}
              </Flexbox>
            </AccordionTrigger>
            <Flexbox
              horizontal
              align="center"
              gap={2}
              className={cx(
                'accordion-action',
                accordionStyles.action,
                accordionStyles.actionBorderless,
              )}
            >
              <DropdownMenu items={dropdownMenu}>
                <ActionIcon
                  aria-label={t('more')}
                  icon={MoreHorizontalIcon}
                  size={'small'}
                  style={{ flex: 'none' }}
                  title={t('more')}
                />
              </DropdownMenu>
              {canCreateTopic && (
                <ActionIcon
                  aria-label={t('newTopic', { ns: 'topic' })}
                  icon={PlusIcon}
                  size={'small'}
                  style={{ flex: 'none' }}
                  title={t('newTopic', { ns: 'topic' })}
                  onClick={handleNewTopic}
                />
              )}
            </Flexbox>
          </AccordionHeader>
        </ContextMenuTrigger>
        <AccordionPanel>
          <Suspense fallback={<SkeletonList rows={3} />}>
            <RecentsList error={syncStatus.error} onRetry={() => void refreshRecents()} />
          </Suspense>
        </AccordionPanel>
      </AccordionItem>
    </AccordionRoot>
  );
});

export default Recents;
