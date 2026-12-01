/**
 * @vitest-environment happy-dom
 */
import { act, render, screen } from '@testing-library/react';
import { createElement as h, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useElectronStore } from '@/store/electron';

// The settings sidebar is portal'd into the shell (frozen root router on
// desktop). This binds `@/hooks/useActiveLocation` to the real desktop variant,
// which mirrors the active tab's url from the electron store, and asserts the
// sidebar's active-tab highlight follows a store-driven tab switch — the
// Critical-2 regression (raw useLocation would freeze at the boot url).
vi.mock('@/hooks/useActiveLocation', async () => await import('@/hooks/useActiveLocation.desktop'));

vi.mock('../../hooks/useCategory', () => ({
  SettingsGroupKey: { Account: 'account', General: 'general' },
  useCategory: () => [
    {
      items: [
        { icon: () => null, key: 'profile', label: 'Profile' },
        { icon: () => null, key: 'appearance', label: 'Appearance' },
      ],
      key: 'account',
      scope: 'account',
      title: 'Account',
    },
  ],
}));

vi.mock('@/features/SettingsSearch', () => ({
  getTabUrl: (tab: string) => `/settings/${tab}`,
  SearchSection: ({ children }: { children?: ReactNode }) => h('div', null, children),
}));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));

const { useWorkspaces } = vi.hoisted(() => ({ useWorkspaces: vi.fn() }));

vi.mock('@/business/client/hooks/useWorkspaces', () => ({ useWorkspaces }));

vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({ active, title }: { active?: boolean; title: ReactNode }) =>
    h('button', { 'data-active': String(!!active), 'type': 'button' }, title),
}));

vi.mock('react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => h('span', null, children),
}));

const tab = (id: string, url: string) => ({ id, lastVisited: 0, url });

const activeStateOf = (label: string) =>
  screen.getByText(label).closest('button')?.getAttribute('data-active');

beforeEach(() => {
  // No workspaces by default: the existing active-tab assertions stay about the nav.
  useWorkspaces.mockReturnValue([]);
});

afterEach(() => {
  useElectronStore.setState({ activeTabId: null, tabs: [] });
});

describe('settings sidebar active tab (desktop)', () => {
  it('follows the active tab url via the electron store mirror', async () => {
    useElectronStore.setState({
      activeTabId: 't1',
      tabs: [tab('t1', '/settings/profile'), tab('t2', '/settings/appearance')],
    });

    const { default: Body } = await import('./index');
    render(h(Body));

    expect(activeStateOf('Profile')).toBe('true');
    expect(activeStateOf('Appearance')).toBe('false');

    act(() => useElectronStore.setState({ activeTabId: 't2' }));

    expect(activeStateOf('Profile')).toBe('false');
    expect(activeStateOf('Appearance')).toBe('true');
  });
});

describe('settings sidebar workspace directory', () => {
  it('lists the workspaces the member belongs to', async () => {
    useWorkspaces.mockReturnValue([
      { id: 'ws-1', name: 'Platform Tech', slug: 'platform-tech' },
      { id: 'ws-2', name: 'Ops', slug: 'ops' },
    ]);
    useElectronStore.setState({
      activeTabId: 't1',
      tabs: [tab('t1', '/settings/profile')],
    });

    const { default: Body } = await import('./index');
    render(h(Body));

    expect(screen.getByText('workspaceDirectory.title')).toBeInTheDocument();
    expect(screen.getByText('Platform Tech')).toBeInTheDocument();
    expect(screen.getByText('Ops')).toBeInTheDocument();
    expect(screen.queryByText('workspaceDirectory.empty')).not.toBeInTheDocument();
  });

  it('explains the empty directory instead of rendering a blank block', async () => {
    useWorkspaces.mockReturnValue([]);
    useElectronStore.setState({
      activeTabId: 't1',
      tabs: [tab('t1', '/settings/profile')],
    });

    const { default: Body } = await import('./index');
    render(h(Body));

    expect(screen.getByText('workspaceDirectory.empty')).toBeInTheDocument();
  });
});
