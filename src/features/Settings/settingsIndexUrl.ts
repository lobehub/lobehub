import { getTabUrl } from '@/features/SettingsSearch';
import { getSettingsDefaultTab } from '@/features/SettingsSwitch/settingsScope';
import { SettingsTabs } from '@/store/global/initialState';

import { type CategoryGroup } from './hooks/useCategory';

/**
 * Where `/settings` lands. In a split sidebar (workspace members): the
 * personal space set's first tab, so settings lead with the space instead of
 * the account set. In a flat sidebar (no workspace): the list's first tab.
 * Profile is the fallback when no tab qualifies.
 */
export const getSettingsIndexUrl = (
  groups: Pick<CategoryGroup, 'items' | 'scope'>[],
  split = true,
): string => {
  const tab = split
    ? getSettingsDefaultTab(groups)
    : groups.flatMap((group) => group.items).find((item) => !item.href)?.key;

  return getTabUrl(tab ?? SettingsTabs.Profile);
};
