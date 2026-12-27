import { useMemo } from 'react';

import type { SettingsSearchScope, SettingsSearchTab } from '@/features/SettingsSearch';
import { SettingsTabs } from '@/store/global/initialState';
import { WorkspaceSettingsTabs } from '@/types/workspaceSettings';

import type { WorkspaceSettingCategoryGroup } from './useCategory';

/**
 * Workspace tabs whose page is the personal settings page (or renders the same
 * anchored rows), so item-level search results can deep-link into them.
 * Billing, credits, storage, notification, … render workspace-specific pages
 * and only get tab-level entries.
 */
const ITEM_TABS: ReadonlySet<SettingsSearchTab> = new Set<SettingsSearchTab>([
  SettingsTabs.Advanced,
  SettingsTabs.Appearance,
  SettingsTabs.Conversation,
  SettingsTabs.Hotkey,
  SettingsTabs.Labs,
  SettingsTabs.Profile,
  SettingsTabs.Provider,
  SettingsTabs.ServiceModel,
  // Personal-only account tabs: their items link into the personal page.
  SettingsTabs.Memory,
  SettingsTabs.Proxy,
  SettingsTabs.Referral,
  SettingsTabs.SystemTools,
]);

/**
 * Follow-up / input completion live on Conversation; the Service Model page
 * hides them, so its keywords must not match them either.
 */
const KEYWORD_OWNER_TABS: readonly SettingsSearchTab[] = [SettingsTabs.Conversation];

/** Workspace tab keys whose value differs from the matching personal tab */
const SEARCH_TAB_ALIASES: Partial<Record<WorkspaceSettingsTabs, SettingsSearchTab>> = {
  [WorkspaceSettingsTabs.Stats]: SettingsTabs.Stats,
};

export const getWorkspaceSettingsTabUrl = (slug: string, tab: WorkspaceSettingsTabs) =>
  `/${slug}/settings/${tab}`;

/**
 * Settings-search scope for the workspace sidebar: indexes exactly the tabs
 * the sidebar shows (inheriting its permission gating), linking into
 * `/:slug/settings/*`.
 */
export const useWorkspaceSettingsSearchScope = (
  slug: string | null | undefined,
  groups: WorkspaceSettingCategoryGroup[],
): SettingsSearchScope =>
  useMemo(
    () => ({
      categoryGroups: groups.map((group) => ({
        items: group.items.map((item) => ({
          href:
            item.href ??
            (slug
              ? getWorkspaceSettingsTabUrl(slug, item.key as WorkspaceSettingsTabs)
              : undefined),
          icon: item.icon,
          key: SEARCH_TAB_ALIASES[item.key as WorkspaceSettingsTabs] ?? item.key,
          label: item.label,
        })),
        key: group.key,
        title: group.title,
      })),
      itemTabs: ITEM_TABS,
      keywordOwnerTabs: KEYWORD_OWNER_TABS,
      // A page that holds another tab's content answers its keywords too.
      mergedTabs: Object.fromEntries(
        groups.flatMap((group) =>
          group.items.flatMap((item) => (item.mergedTabs ? [[item.key, item.mergedTabs]] : [])),
        ),
      ),
      providerUrl: (providerId: string) => `/${slug}/settings/provider/${providerId}`,
    }),
    [groups, slug],
  );
