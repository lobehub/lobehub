/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resetRememberedSettingsTabs } from '@/features/SettingsSwitch/settingsScope';

import { usePersonalSettingsScope } from './usePersonalSettingsScope';

const mocks = vi.hoisted(() => ({ pathname: '/settings/profile' }));

vi.mock('@/hooks/useActiveLocation', () => ({
  useActiveLocation: () => ({ pathname: mocks.pathname }),
}));

vi.mock('@/features/SettingsSearch', () => ({
  getTabUrl: (tab: string) => `/settings/${tab}`,
}));

vi.mock('./useCategory', () => {
  const groups = [
    { items: [{ key: 'profile' }], key: 'account', scope: 'account', title: 'Account' },
    { items: [{ key: 'provider' }], key: 'agent', scope: 'space', title: 'Agent' },
  ];
  return { useCategory: () => groups };
});

beforeEach(() => {
  resetRememberedSettingsTabs();
});

// The personal account's `/settings` is one list for every user, workspace
// member or not; only a workspace's `/:slug/settings` splits.
describe('usePersonalSettingsScope', () => {
  it.each(['/settings/profile', '/settings/provider'])(
    'does not split the sidebar or offer a switch card on %s',
    (pathname) => {
      mocks.pathname = pathname;
      const { result } = renderHook(() => usePersonalSettingsScope());

      expect(result.current.split).toBe(false);
      expect(result.current.switchUrl).toBeUndefined();
      expect(result.current.scopeGroups.map((group) => group.key)).toEqual(['account', 'agent']);
    },
  );
});
