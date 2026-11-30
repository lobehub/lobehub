import { useCallback, useMemo } from 'react';

import { getTabUrl } from '@/features/SettingsSearch';
import { useSettingsScopeSwitch } from '@/features/SettingsSwitch/useSettingsScopeSwitch';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { SettingsTabs } from '@/store/global/initialState';

import { useCategory } from './useCategory';

/** Space key of the personal space in the remembered-tab registry. */
export const PERSONAL_SETTINGS_SPACE_KEY = 'personal';

/**
 * Active tab of `/settings/*` and which settings set it belongs to: the
 * account set or the personal space set.
 *
 * The personal account never splits its sidebar: every user, workspace member
 * or not, gets one list under "Settings" with no switch card. Only a
 * workspace's `/:slug/settings` splits into its account and workspace sets.
 */
export const usePersonalSettingsScope = () => {
  const categoryGroups = useCategory();
  const location = useActiveLocation();

  // pathname is like /settings/profile or /settings/provider/xxx
  const activeTab = useMemo(() => {
    const pathParts = location.pathname.split('/');
    if (pathParts.length >= 3 && pathParts[2]) return pathParts[2] as SettingsTabs;
    return SettingsTabs.Profile;
  }, [location.pathname]);

  const tabUrl = useCallback(
    (tab: SettingsTabs) =>
      categoryGroups.flatMap((group) => group.items).find((item) => item.key === tab)?.href ??
      getTabUrl(tab),
    [categoryGroups],
  );

  const scopeSwitch = useSettingsScopeSwitch({
    activeTab,
    groups: categoryGroups,
    spaceKey: PERSONAL_SETTINGS_SPACE_KEY,
    split: false,
    tabUrl,
  });

  return { ...scopeSwitch, activeTab, categoryGroups, tabUrl };
};
