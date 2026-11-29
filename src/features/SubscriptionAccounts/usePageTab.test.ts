import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';

import { CAPACITY_TAB_SEARCH, resolvePageBody, usePageTab } from './usePageTab';

const render = (initialEntry: string) =>
  renderHook(
    () => {
      const [tab, setTab] = usePageTab();
      return { search: useLocation().search, setTab, tab };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(MemoryRouter, { initialEntries: [initialEntry] }, children),
    },
  );

describe('usePageTab', () => {
  it('opens the accounts tab by default and on unknown values', () => {
    expect(render('/settings/subscription-accounts').result.current.tab).toBe('accounts');
    expect(render('/settings/subscription-accounts?tab=nope').result.current.tab).toBe('accounts');
  });

  it('opens the capacity tab from the home board link', () => {
    expect(render(`/settings/subscription-accounts${CAPACITY_TAB_SEARCH}`).result.current.tab).toBe(
      'capacity',
    );
  });

  it('opens the pools tab from the URL', () => {
    expect(render('/settings/subscription-accounts?tab=pools').result.current.tab).toBe('pools');
  });

  it('keeps the tab in the URL and leaves it clean for accounts', () => {
    const { result } = render('/settings/subscription-accounts?keep=1');

    act(() => result.current.setTab('capacity'));
    expect(result.current.tab).toBe('capacity');
    expect(result.current.search).toBe('?keep=1&tab=capacity');

    act(() => result.current.setTab('accounts'));
    expect(result.current.tab).toBe('accounts');
    expect(result.current.search).toBe('?keep=1');
  });
});

describe('resolvePageBody', () => {
  const base = { failed: false, settling: false, tab: 'accounts' as const, total: 22, visible: 22 };

  it('opens the account list by default and the calendar on the capacity tab', () => {
    expect(resolvePageBody(base)).toEqual({ body: 'accounts', showTabs: true });
    expect(resolvePageBody({ ...base, tab: 'capacity' })).toEqual({
      body: 'capacity',
      showTabs: true,
    });
  });

  it('shows one filter-empty state on either tab', () => {
    expect(resolvePageBody({ ...base, visible: 0 }).body).toBe('filterEmpty');
    expect(resolvePageBody({ ...base, tab: 'capacity', visible: 0 }).body).toBe('filterEmpty');
  });

  it('keeps the tabs on an empty account list only when Pools has something to offer', () => {
    expect(resolvePageBody({ ...base, total: 0, visible: 0 })).toEqual({
      body: 'empty',
      showTabs: false,
    });
    expect(resolvePageBody({ ...base, poolsReachable: true, total: 0, visible: 0 })).toEqual({
      body: 'empty',
      showTabs: true,
    });
    expect(
      resolvePageBody({ ...base, failed: true, poolsReachable: true, total: 0, visible: 0 }),
    ).toEqual({ body: 'loadFailed', showTabs: false });
  });

  it('shows the pools whatever the account filters leave, even with no accounts', () => {
    expect(resolvePageBody({ ...base, tab: 'pools', visible: 0 })).toEqual({
      body: 'pools',
      showTabs: true,
    });
    expect(resolvePageBody({ ...base, tab: 'pools', total: 0, visible: 0 })).toEqual({
      body: 'pools',
      showTabs: true,
    });
  });

  it('hides the tabs while loading, after a failed load and with no accounts', () => {
    expect(resolvePageBody({ ...base, settling: true, total: 0, visible: 0 })).toEqual({
      body: 'loading',
      showTabs: false,
    });
    expect(resolvePageBody({ ...base, failed: true, total: 0, visible: 0 })).toEqual({
      body: 'loadFailed',
      showTabs: false,
    });
    expect(resolvePageBody({ ...base, total: 0, visible: 0 })).toEqual({
      body: 'empty',
      showTabs: false,
    });
  });

  it('keeps the tabs when a refresh fails over accounts already listed', () => {
    expect(resolvePageBody({ ...base, failed: true })).toEqual({
      body: 'accounts',
      showTabs: true,
    });
  });
});
