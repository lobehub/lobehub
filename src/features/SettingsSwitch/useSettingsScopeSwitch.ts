import { useEffect, useMemo } from 'react';

import {
  filterGroupsByScope,
  getActiveSettingsScope,
  getSettingsScopeEntryTab,
  otherSettingsScope,
  rememberSettingsTab,
  type ScopedSettingsGroup,
  type SettingsScope,
} from './settingsScope';

interface UseSettingsScopeSwitchOptions<Group extends ScopedSettingsGroup> {
  activeTab: string | undefined;
  groups: Group[];
  /** `personal` for `/settings/*`, the workspace slug for `/:slug/settings/*`. */
  spaceKey: string;
  /**
   * Whether the sidebar splits into the two sets. Off for a user who belongs
   * to no workspace: with a single space there is nothing to tell the account
   * apart from, so the sidebar lists every group and shows no switch card.
   * Defaults to on.
   */
  split?: boolean;
  tabUrl: (tab: Group['items'][number]['key']) => string;
}

interface SettingsScopeSwitch<Group> {
  /** The set the active tab belongs to; a split sidebar shows only its groups. */
  scope: SettingsScope;
  /** The groups the sidebar lists: the active set's, or every group when not split. */
  scopeGroups: Group[];
  split: boolean;
  /** The other set, which the switch card opens. */
  switchScope: SettingsScope;
  /** Undefined when the sidebar is not split or the other set has no visible tab. */
  switchUrl?: string;
}

/**
 * Splits a settings sidebar into its account and space sets, remembers the
 * last tab of the visible set and resolves where the switch card leads.
 */
export const useSettingsScopeSwitch = <Group extends ScopedSettingsGroup>({
  activeTab,
  groups,
  spaceKey,
  split = true,
  tabUrl,
}: UseSettingsScopeSwitchOptions<Group>): SettingsScopeSwitch<Group> => {
  const scope = getActiveSettingsScope(groups, activeTab);
  const switchScope = otherSettingsScope(scope);
  const scopeGroups = useMemo(
    () => (split ? filterGroupsByScope(groups, scope) : groups),
    [groups, scope, split],
  );
  const isListed = scopeGroups.some((group) =>
    group.items.some((item) => !item.href && item.key === activeTab),
  );

  useEffect(() => {
    if (activeTab && isListed) rememberSettingsTab(spaceKey, scope, activeTab);
  }, [activeTab, isListed, scope, spaceKey]);

  // Read on every render (cheap) so the card follows the tab remembered above.
  const switchTab = split ? getSettingsScopeEntryTab(spaceKey, switchScope, groups) : undefined;

  return {
    scope,
    scopeGroups,
    split,
    switchScope,
    switchUrl: switchTab ? tabUrl(switchTab) : undefined,
  };
};
