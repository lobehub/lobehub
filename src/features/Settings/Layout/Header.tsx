'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import SideBarHeaderLayout from '@/features/NavPanel/SideBarHeaderLayout';
import { useSettingsBreadcrumb } from '@/features/SettingsSwitch/useSettingsBreadcrumb';

import {
  PERSONAL_SETTINGS_SPACE_KEY,
  usePersonalSettingsScope,
} from '../hooks/usePersonalSettingsScope';

const PERSONAL_SPACE = { kind: 'personal' } as const;

const Header = memo(() => {
  const { t } = useTranslation('common');
  const { activeTab, categoryGroups, scope, split, tabUrl } = usePersonalSettingsScope();
  // "Personal Space Settings", then "› Account Settings" in the account set.
  const breadcrumb = useSettingsBreadcrumb({
    activeTab,
    fallbackHref: '/settings',
    groups: categoryGroups,
    scope,
    space: PERSONAL_SPACE,
    spaceKey: PERSONAL_SETTINGS_SPACE_KEY,
    tabUrl,
  });

  // The personal sidebar is one list, so it is titled plainly "Settings"
  // instead of naming the personal space or the account set apart.
  return (
    <SideBarHeaderLayout
      breadcrumb={split ? breadcrumb : [{ href: '/settings', title: t('tab.setting') }]}
    />
  );
});

export default Header;
