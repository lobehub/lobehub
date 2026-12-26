import { SkillsIcon } from '@lobehub/ui/icons';
import { HomeIcon, SearchIcon } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { getRouteById } from '@/config/routes';
import { getMarketplaceEntryPath, MARKETPLACE_SEGMENT } from '@/features/Marketplace/paths';
import { useGlobalStore } from '@/store/global';
import { SidebarTabKey } from '@/store/global/initialState';
import { MEMORY_SECTION_KEY, SKILLS_SECTION_KEY } from '@/store/global/selectors/systemStatus';
import { featureFlagsSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

export interface NavItem {
  /** First path segment that marks this item active, when it differs from `key`. */
  activeTab?: string;
  additionalActiveTabs?: string[];
  hidden?: boolean;
  icon: any;
  isNew?: boolean;
  key: string;
  onClick?: () => void;
  title: string;
  url?: string;
}

export interface NavLayout {
  bottomMenuItems: NavItem[];
  footer: {
    hideGitHub: boolean;
    layout: 'expanded' | 'compact';
    showEvalEntry: boolean;
    showSettingsEntry: boolean;
  };
  topNavItems: NavItem[];
  userPanel: {
    showDataImporter: boolean;
    showMemory: boolean;
  };
}

export const useNavLayout = (): NavLayout => {
  const { t } = useTranslation(['common', 'chat']);
  const toggleCommandMenu = useGlobalStore((s) => s.toggleCommandMenu);
  const { showMarket, hideGitHub } = useServerConfigStore(featureFlagsSelectors);
  const enableProjects = useUserStore(labPreferSelectors.enableProjects);

  const topNavItems = useMemo(
    () =>
      [
        {
          icon: SearchIcon,
          key: 'search',
          onClick: () => toggleCommandMenu(true),
          title: t('tab.search'),
        },
        {
          icon: HomeIcon,
          key: SidebarTabKey.Home,
          title: t('tab.home'),
          url: '/',
        },
        {
          icon: getRouteById('tasks')!.icon,
          additionalActiveTabs: ['goals', 'goal', 'task'],
          key: SidebarTabKey.Tasks,
          title: t('tab.goalsAndTasks', { ns: 'chat' }),
          url: '/tasks',
        },
        {
          // Keyed `project` to match the sidebar layout id; the page is `/projects`.
          activeTab: 'projects',
          hidden: !enableProjects,
          icon: getRouteById('project')!.icon,
          key: 'project',
          title: t('tab.projects'),
          url: '/projects',
        },
        {
          icon: getRouteById('resource')!.icon,
          key: SidebarTabKey.Resource,
          title: t('tab.resource'),
          url: '/resource',
        },
      ] as NavItem[],
    [t, toggleCommandMenu, enableProjects],
  );

  const bottomMenuItems = useMemo(
    () =>
      [
        {
          icon: getRouteById('image')!.icon,
          key: SidebarTabKey.Image,
          title: t('tab.generation'),
          url: '/image',
        },
        // Always shown: installed skills and connectors live in the Marketplace,
        // so with the market off the entry opens straight on the installed skills.
        {
          activeTab: MARKETPLACE_SEGMENT,
          icon: getRouteById('community')!.icon,
          key: SidebarTabKey.Community,
          title: t('tab.marketplace'),
          url: getMarketplaceEntryPath(showMarket),
        },
        // Every agent's own skills (`/skills/:id`); `/skills` opens the first.
        {
          icon: SkillsIcon,
          key: SKILLS_SECTION_KEY,
          title: t('tab.skills'),
          url: '/skills',
        },
        // The member's own memory, in every space. Both start in "More".
        {
          activeTab: 'memory',
          icon: getRouteById('memory')!.icon,
          key: MEMORY_SECTION_KEY,
          title: t('tab.memory'),
          url: '/memory',
        },
      ] as NavItem[],
    [t, showMarket],
  );

  const footer = useMemo(
    () => ({
      hideGitHub: !!hideGitHub,
      layout: 'compact' as const,
      showEvalEntry: false,
      showSettingsEntry: true,
    }),
    [hideGitHub],
  );

  const userPanel = useMemo(
    () => ({
      showDataImporter: false,
      // Memory is reached through Settings; keep the user dropdown focused on
      // account / settings.
      showMemory: false,
    }),
    [],
  );

  return { bottomMenuItems, footer, topNavItems, userPanel };
};
