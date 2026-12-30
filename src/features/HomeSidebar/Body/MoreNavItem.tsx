'use client';

import type { DropdownItem } from '@lobehub/ui';
import { DropdownMenu, Icon } from '@lobehub/ui';
import { CircleEllipsisIcon, SlidersHorizontalIcon } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import NavItem from '@/features/NavPanel/components/NavItem';
import type { NavItem as NavItemType } from '@/hooks/useNavLayout';

import { openCustomizeSidebarModal } from './CustomizeSidebarModal';

export const isNavItemActive = (item: NavItemType, tab: string): boolean =>
  tab === (item.activeTab ?? item.key) || !!item.additionalActiveTabs?.includes(tab);

/** The "More" menu: the nav links kept out of the sidebar, then the customizer that moves them back. */
export const useMoreMenuItems = (
  items: NavItemType[],
  onNavigate: (url: string) => void,
): DropdownItem[] => {
  const { t } = useTranslation('common');

  return useMemo<DropdownItem[]>(
    () => [
      ...items.map((item) => ({
        icon: <Icon icon={item.icon} />,
        key: item.key,
        label: item.title,
        onClick: () => onNavigate(item.url!),
      })),
      ...(items.length > 0 ? [{ type: 'divider' as const }] : []),
      {
        icon: <Icon icon={SlidersHorizontalIcon} />,
        key: 'customizeSidebar',
        label: t('navPanel.customizeSidebar'),
        onClick: () => openCustomizeSidebarModal(),
      },
    ],
    [items, onNavigate, t],
  );
};

interface MoreNavItemProps {
  /** Nav links the user keeps out of the sidebar, in sidebar order. */
  items: NavItemType[];
  onNavigate: (url: string) => void;
  tab: string;
}

/** The sidebar "More" row. */
const MoreNavItem = memo<MoreNavItemProps>(({ items, onNavigate, tab }) => {
  const { t } = useTranslation('common');
  const menuItems = useMoreMenuItems(items, onNavigate);

  // The row stands in for the page it hides, so it keeps the location visible.
  const active = items.some((item) => isNavItemActive(item, tab));

  return (
    <DropdownMenu items={menuItems} nativeButton={false} placement={'rightTop'}>
      <div>
        <NavItem active={active} icon={CircleEllipsisIcon} title={t('navPanel.more')} />
      </div>
    </DropdownMenu>
  );
});

MoreNavItem.displayName = 'MoreNavItem';

export default MoreNavItem;
