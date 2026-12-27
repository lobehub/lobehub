import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SettingsTabs } from '@/store/global/initialState';

import { useSettingsIndexUrl } from './useSettingsIndexUrl';

const mocks = vi.hoisted(() => ({
  groups: [] as any[],
  serverConfigInit: false,
}));

vi.mock('./useCategory', () => ({
  useCategory: () => mocks.groups,
}));

vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: (selector: (s: { serverConfigInit: boolean }) => unknown) =>
    selector({ serverConfigInit: mocks.serverConfigInit }),
}));

describe('useSettingsIndexUrl', () => {
  // Cold Electron load: flags arrive after the first render. Redirecting on
  // that first render could pick a tab the loaded config hides.
  it('waits for the server config, then opens the first tab of the list', () => {
    mocks.serverConfigInit = false;
    mocks.groups = [
      { items: [{ key: SettingsTabs.Profile }], scope: 'account' },
      { items: [{ key: SettingsTabs.Plans }], scope: 'space' },
    ];

    const { rerender, result } = renderHook(() => useSettingsIndexUrl());

    expect(result.current).toBeUndefined();

    mocks.serverConfigInit = true;
    rerender();

    expect(result.current).toBe('/settings/profile');
  });
});
