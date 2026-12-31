import { useMemo } from 'react';

import type {
  SettingsSearchCategoryGroup,
  SettingsSearchScope,
  SettingsSearchTab,
} from '@/features/SettingsSearch';
import { SettingsTabs } from '@/store/global/initialState';

/**
 * Personal Usage holds the balance and invoices (`/settings/credits` and
 * `/settings/invoices` redirect into it), so it answers their keywords as well.
 * Workspace settings mark the same merge on their Usage item.
 */
const MERGED_TABS: Partial<Record<string, readonly SettingsSearchTab[]>> = {
  [SettingsTabs.Usage]: [SettingsTabs.Credits, SettingsTabs.Invoices],
};

/**
 * Follow-up / input completion live on Conversation; the Service Model page
 * hides them, so its keywords must not match them either.
 */
const KEYWORD_OWNER_TABS: readonly SettingsSearchTab[] = [SettingsTabs.Conversation];

/** Settings-search scope for the personal sidebar. */
export const usePersonalSettingsSearchScope = (
  categoryGroups: SettingsSearchCategoryGroup[],
): SettingsSearchScope =>
  useMemo(
    () => ({ categoryGroups, keywordOwnerTabs: KEYWORD_OWNER_TABS, mergedTabs: MERGED_TABS }),
    [categoryGroups],
  );
