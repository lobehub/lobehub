import { describe, expect, it } from 'vitest';

import { SettingsTabs } from '@/store/global/initialState';

import { getSettingsIndexUrl } from './settingsIndexUrl';

const item = (key: SettingsTabs, href?: string) => ({ href, icon: undefined, key, label: key });

describe('getSettingsIndexUrl', () => {
  // The personal sidebar is one list led by the account groups, so `/settings`
  // opens Profile rather than the first personal space tab.
  it('opens the first tab of the list', () => {
    const groups = [
      { items: [item(SettingsTabs.Profile)] },
      { items: [item(SettingsTabs.Plans), item(SettingsTabs.Usage)] },
    ];

    expect(getSettingsIndexUrl(groups)).toBe('/settings/profile');
  });

  it('opens the provider list when Provider comes first', () => {
    expect(getSettingsIndexUrl([{ items: [item(SettingsTabs.Provider)] }])).toBe(
      '/settings/provider/all',
    );
  });

  it('skips a link out of /settings', () => {
    const groups = [{ items: [item(SettingsTabs.Plans, '/elsewhere'), item(SettingsTabs.Usage)] }];

    expect(getSettingsIndexUrl(groups)).toBe('/settings/usage');
  });

  it('falls back to Profile when the list has no tab', () => {
    expect(getSettingsIndexUrl([])).toBe('/settings/profile');
  });
});
