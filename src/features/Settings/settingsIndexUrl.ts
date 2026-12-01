import { getTabUrl } from '@/features/SettingsSearch';
import { SettingsTabs } from '@/store/global/initialState';

import { type CategoryGroup } from './hooks/useCategory';

/**
 * Where `/settings` lands: the first tab of the personal sidebar's one list,
 * skipping links out of `/settings`. Profile is the fallback when no tab
 * qualifies.
 */
export const getSettingsIndexUrl = (groups: Pick<CategoryGroup, 'items'>[]): string => {
  const tab = groups.flatMap((group) => group.items).find((item) => !item.href)?.key;

  return getTabUrl(tab ?? SettingsTabs.Profile);
};
