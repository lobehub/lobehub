'use client';

import type { DropdownItem } from '@lobehub/ui';
import { AccordionRoot, ActionIcon, DropdownMenu, Flexbox, Icon } from '@lobehub/ui';
import { CircleEllipsisIcon, MoreHorizontalIcon, SlidersHorizontalIcon } from 'lucide-react';
import type { Key, ReactElement } from 'react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import Recents from '@/features/Home/Recents';
import NavItem from '@/features/NavPanel/components/NavItem';
import { useNavItemMetrics } from '@/features/NavPanel/density';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useActiveTabKey } from '@/hooks/useActiveTabKey';
import type { NavItem as NavItemType } from '@/hooks/useNavLayout';
import { useNavLayout } from '@/hooks/useNavLayout';
import type { NativeContextMenuItem } from '@/libs/contextMenu/types';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import {
  setSidebarSectionHidden,
  SIDEBAR_SENTINEL_IDS,
} from '@/store/global/selectors/systemStatus';
import { useUserStore } from '@/store/user';
import { isModifierClick } from '@/utils/navigation';

import Agent from './Agent';
import Channels from './Channels';
import { openCustomizeSidebarModal } from './CustomizeSidebarModal';
import Favorites from './Favorites';
import MoreNavItem, { isNavItemActive } from './MoreNavItem';
import Projects from './Projects';
import { useSyncWorkspaceSidebarPreference } from './useSyncWorkspaceSidebarPreference';

export enum GroupKey {
  Agent = 'agent',
  Channels = 'channels',
  Community = 'community',
  Favorites = 'favorites',
  Pages = 'pages',
  Project = 'project',
  Recents = 'recents',
  Resource = 'resource',
}

const ACCORDION_KEYS = new Set<string>([
  GroupKey.Favorites,
  GroupKey.Project,
  GroupKey.Agent,
  GroupKey.Channels,
]);

/** Keys rendered in the header — must be excluded from the body to avoid duplicates
 * when migrating users whose persisted sidebarItems still include them. */
const HEADER_KEYS = new Set<string>(['home', 'search']);

const accordionComponents: Record<string, (key: string) => ReactElement> = {
  [GroupKey.Agent]: (key) => <Agent itemKey={key} key={key} />,
  [GroupKey.Favorites]: (key) => <Favorites itemKey={key} key={key} />,
  [GroupKey.Project]: (key) => <Projects itemKey={key} key={key} />,
};

const mergeSidebarExpandedKeys = (
  currentKeys: string[],
  accordionKeys: string[],
  expandedKeys: Key[],
): string[] => {
  const nextExpandedKeys = new Set(expandedKeys.map(String));
  const accordionKeySet = new Set(accordionKeys);
  const nextKeys = currentKeys.filter((key) => !accordionKeySet.has(key));

  for (const key of accordionKeys) {
    if (nextExpandedKeys.has(key)) nextKeys.push(key);
  }

  return nextKeys;
};

const Body = memo(() => {
  const { t } = useTranslation('common');
  const { panelPaddingInline } = useNavItemMetrics();
  const tab = useActiveTabKey();
  const navigate = useWorkspaceAwareNavigate();
  const { topNavItems, bottomMenuItems } = useNavLayout();
  const activeWorkspaceId = useActiveWorkspaceId();
  // The Agents section subtracts the caller's sidebar-hidden items,
  // and the section layout syncs per-member — both live in the workspace
  // user preference, so load it alongside the sidebar.
  const useFetchWorkspaceUserPreference = useUserStore((s) => s.useFetchWorkspaceUserPreference);
  useFetchWorkspaceUserPreference();
  useSyncWorkspaceSidebarPreference(activeWorkspaceId);
  const sidebarItems = useGlobalStore(systemStatusSelectors.sidebarItems(activeWorkspaceId));
  const sidebarExpandedKeys = useGlobalStore(
    systemStatusSelectors.sidebarExpandedKeys(activeWorkspaceId),
  );
  const hiddenSections = useGlobalStore(
    systemStatusSelectors.hiddenSidebarSections(activeWorkspaceId),
  );
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);

  const hideSection = useCallback(
    (key: string) => {
      updateSystemStatus({
        hiddenSidebarSections: setSidebarSectionHidden(hiddenSections, key, true),
      });
    },
    [hiddenSections, updateSystemStatus],
  );

  const getContextMenuItems = useCallback(
    (key: string): DropdownItem[] => {
      const items: NativeContextMenuItem[] = [
        {
          icon: <Icon icon={CircleEllipsisIcon} />,
          key: 'moveToMore',
          label: t('navPanel.moveToMore'),
          onClick: () => hideSection(key),
          sfSymbol: 'ellipsis.circle',
        },
        { type: 'divider' as const },
        {
          icon: <Icon icon={SlidersHorizontalIcon} />,
          key: 'customizeSidebar',
          label: t('navPanel.customizeSidebar'),
          onClick: () => openCustomizeSidebarModal(),
          sfSymbol: 'gearshape',
        },
      ];
      return items as DropdownItem[];
    },
    [t, hideSection],
  );

  // Build a map of nav link items by key
  const navLinkItems = useMemo(() => {
    const map = new Map<string, NavItemType>();
    for (const item of topNavItems) map.set(item.key, item);
    for (const item of bottomMenuItems) map.set(item.key, item);
    return map;
  }, [topNavItems, bottomMenuItems]);

  // Items that must always be visible regardless of hiddenSections
  const isVisible = useCallback(
    (k: string) => {
      return k === GroupKey.Agent || !hiddenSections.includes(k);
    },
    [hiddenSections],
  );

  const visibleKeys = useMemo(
    // The saved order may still hold the retired bottom spacer (and the Recents
    // migration marker); neither renders, the list is continuous now.
    () =>
      sidebarItems.filter(
        (k) => !HEADER_KEYS.has(k) && !SIDEBAR_SENTINEL_IDS.has(k) && isVisible(k),
      ),
    [sidebarItems, isVisible],
  );

  // Hidden nav links stay reachable from the "More" row instead of disappearing.
  const moreItems = useMemo(
    () =>
      sidebarItems.flatMap((key) => {
        if (HEADER_KEYS.has(key) || isVisible(key)) return [];
        const navItem = navLinkItems.get(key);
        return navItem && !navItem.hidden && navItem.url ? [navItem] : [];
      }),
    [sidebarItems, isVisible, navLinkItems],
  );

  const renderNavLink = useCallback(
    (key: string) => {
      const navItem = navLinkItems.get(key);
      if (!navItem || navItem.hidden) return null;
      return (
        <WorkspaceLink
          key={key}
          to={navItem.url!}
          onClick={(e) => {
            if (isModifierClick(e)) return;
            e.preventDefault();
            navigate(navItem.url!);
          }}
        >
          <NavItem
            active={isNavItemActive(navItem, tab)}
            contextMenuItems={getContextMenuItems(key)}
            icon={navItem.icon}
            title={navItem.title}
            actions={
              <DropdownMenu items={getContextMenuItems(key)}>
                <ActionIcon icon={MoreHorizontalIcon} size={'small'} style={{ flex: 'none' }} />
              </DropdownMenu>
            }
          />
        </WorkspaceLink>
      );
    },
    [navLinkItems, tab, getContextMenuItems, navigate],
  );

  const handleAccordionExpandedChange = useCallback(
    (accordionKeys: string[], expandedKeys: Key[]) => {
      updateSystemStatus({
        sidebarExpandedKeys: mergeSidebarExpandedKeys(
          sidebarExpandedKeys,
          accordionKeys,
          expandedKeys,
        ),
      });
    },
    [sidebarExpandedKeys, updateSystemStatus],
  );

  // Consecutive sections share one group, including Channels' independent accordion.
  // Collapsed headers stack like nav rows; each expanded section adds its own gap below
  // (`sectionItemClassName`), so the group itself sets no gap.
  const content = useMemo(() => {
    const elements: ReactElement[] = [];
    let accGroup: { element: ReactElement; key: string }[] = [];
    let sectionGroup: ReactElement[] = [];
    // "More" follows the last visible nav link (or leads the list when none is visible).
    let moreIndex = 0;

    const flushAccordion = () => {
      if (accGroup.length > 0) {
        const accordionKeys = accGroup.map((item) => item.key);

        sectionGroup.push(
          <AccordionRoot
            indicatorPlacement="inline"
            key={`acc-${sectionGroup.length}`}
            value={sidebarExpandedKeys}
            onValueChange={(keys) => handleAccordionExpandedChange(accordionKeys, keys as string[])}
          >
            {accGroup.map((item) => item.element)}
          </AccordionRoot>,
        );
        accGroup = [];
      }
    };

    const flushSections = () => {
      flushAccordion();
      if (sectionGroup.length > 0) {
        elements.push(<Flexbox key={`sections-${elements.length}`}>{sectionGroup}</Flexbox>);
        sectionGroup = [];
      }
    };

    for (const key of visibleKeys) {
      if (key === GroupKey.Channels) {
        // Channels keep their own accordion (and its unsaved expanded state)
        // but take their place in the section order like the others.
        flushAccordion();
        sectionGroup.push(<Channels itemKey={key} key={key} />);
      } else if (key === GroupKey.Recents) {
        // Recent is always open, so it sits outside the shared, collapsible accordion.
        flushAccordion();
        sectionGroup.push(<Recents itemKey={key} key={key} />);
      } else if (ACCORDION_KEYS.has(key)) {
        const comp = accordionComponents[key]?.(key);
        if (comp) accGroup.push({ element: comp, key });
      } else {
        const link = renderNavLink(key);
        if (link) {
          flushSections();
          elements.push(link);
          moreIndex = elements.length;
        }
      }
    }
    flushSections();

    elements.splice(
      moreIndex,
      0,
      <MoreNavItem items={moreItems} key={'more'} tab={tab} onNavigate={navigate} />,
    );

    return elements;
  }, [
    visibleKeys,
    renderNavLink,
    sidebarExpandedKeys,
    handleAccordionExpandedChange,
    moreItems,
    tab,
    navigate,
  ]);

  return (
    <Flexbox gap={1} paddingInline={panelPaddingInline}>
      {content}
    </Flexbox>
  );
});

export default Body;
