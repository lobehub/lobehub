/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetRememberedSettingsTabs } from '@/features/SettingsSwitch/settingsScope';

import { usePersonalSettingsScope } from './usePersonalSettingsScope';

const mocks = vi.hoisted(() => ({ hasWorkspace: false }));

vi.mock('@/business/client/hooks/useHasWorkspace', () => ({
  useHasWorkspace: () => mocks.hasWorkspace,
}));

vi.mock('@/hooks/useActiveLocation', () => ({
  useActiveLocation: () => ({ pathname: '/settings/profile' }),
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

const groupKeys = () =>
  renderHook(() => usePersonalSettingsScope()).result.current.scopeGroups.map((group) => group.key);

beforeEach(() => {
  resetRememberedSettingsTabs();
});

afterEach(() => {
  mocks.hasWorkspace = false;
});

describe('usePersonalSettingsScope', () => {
  describe('user with no workspace', () => {
    it('does not split the sidebar or offer the account/space switch card', () => {
      const { result } = renderHook(() => usePersonalSettingsScope());

      expect(result.current.split).toBe(false);
      expect(result.current.switchUrl).toBeUndefined();
    });

    it('lists account and space groups together', () => {
      expect(groupKeys()).toEqual(['account', 'agent']);
    });
  });

  describe('workspace member', () => {
    beforeEach(() => {
      mocks.hasWorkspace = true;
    });

    it('splits the sidebar and points the switch card at the personal space set', () => {
      const { result } = renderHook(() => usePersonalSettingsScope());

      expect(result.current.split).toBe(true);
      expect(result.current.scope).toBe('account');
      expect(result.current.switchUrl).toBe('/settings/provider');
    });

    it('lists only the set the active tab belongs to', () => {
      expect(groupKeys()).toEqual(['account']);
    });
  });
});
