import { RESERVED_ROOT_SEGMENTS } from '@/features/Workspace/rootSegments';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { usePathname, useSearchParams } from '@/libs/router/navigation';
import { ProfileTabs, SettingsTabs, SidebarTabKey } from '@/store/global/initialState';

/**
 * Detail and sibling roots that belong to a sidebar tab named differently:
 * `/task/:id` highlights Tasks, `/video` and `/music` highlight Generation (`image`).
 */
const TAB_KEY_ALIASES: Record<string, string> = {
  goal: SidebarTabKey.Goals,
  music: SidebarTabKey.Image,
  project: 'projects',
  task: SidebarTabKey.Tasks,
  video: SidebarTabKey.Image,
};

/**
 * Resolve the sidebar tab key from a pathname. Workspace routes are mirrored
 * under `/:workspaceSlug/...`, so a first segment that is not a reserved root
 * is the slug and the tab is read from the next segment (`/acme` → Home).
 */
export const getActiveTabKey = (pathname: string): SidebarTabKey => {
  const segments = pathname.split('/').filter(Boolean);
  const [first] = segments;
  const tabSegment = first && !RESERVED_ROOT_SEGMENTS.has(first) ? segments[1] : first;

  if (!tabSegment) return SidebarTabKey.Home;

  return (TAB_KEY_ALIASES[tabSegment] ?? tabSegment) as SidebarTabKey;
};

/**
 * Returns the active tab key (chat/market/settings/...)
 * React Router version for SPA
 */
export const useActiveTabKey = () => {
  const { pathname } = useActiveLocation();
  return getActiveTabKey(pathname);
};

/**
 * Returns the active setting page key (?active=common/sync/agent/...)
 * React Router version for SPA
 */
export const useActiveSettingsKey = () => {
  const [searchParams] = useSearchParams();
  const tabs = searchParams.get('active');
  if (!tabs) return SettingsTabs.Appearance;
  return tabs as SettingsTabs;
};

/**
 * Returns the active profile page key (profile/security/stats/...)
 * React Router version for SPA
 */
export const useActiveProfileKey = () => {
  const pathname = usePathname();

  const tabs = pathname.split('/').at(-1);

  if (tabs === 'profile') return ProfileTabs.Profile;

  return tabs as ProfileTabs;
};
