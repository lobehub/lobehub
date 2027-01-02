import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface GlobalStateMock {
  toggleCommandMenu: () => void;
}

const mocks = vi.hoisted(() => ({
  activeWorkspaceSlug: null as string | null,
  businessNavItems: [] as {
    activeTab?: string;
    icon: () => string;
    key: string;
    title: string;
    url?: string;
  }[],
  enableDashboard: false,
  showMarket: true,
}));

vi.mock('@/config/routes', () => ({
  getRouteById: (id: string) => ({
    icon: () => id,
  }),
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: GlobalStateMock) => unknown) =>
    selector({ toggleCommandMenu: vi.fn() }),
}));

const ENABLE_DASHBOARD = 'enableDashboard';
vi.mock('@/store/serverConfig', () => ({
  featureFlagsSelectors: 'featureFlags',
  serverConfigSelectors: { enableDashboard: ENABLE_DASHBOARD },
  useServerConfigStore: (selector: unknown) =>
    selector === ENABLE_DASHBOARD
      ? mocks.enableDashboard
      : { hideGitHub: false, showMarket: mocks.showMarket },
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => mocks.activeWorkspaceSlug,
}));

vi.mock('@/business/client/hooks/useBusinessNavItems', () => ({
  useBusinessNavItems: () => mocks.businessNavItems,
}));

describe('useNavLayout', () => {
  beforeEach(() => {
    mocks.activeWorkspaceSlug = null;
    mocks.businessNavItems = [];
    mocks.showMarket = true;
    mocks.enableDashboard = false;
  });

  const dashboardItem = async () => {
    const { useNavLayout } = await import('./useNavLayout');
    const { result } = renderHook(() => useNavLayout());
    return result.current.topNavItems.find((item) => item.key === 'dashboard');
  };

  // Boards stay reachable at /dashboard and from widget links; the home
  // sidebar no longer carries an entry for them.
  it.each([null, 'lobe-team'])(
    'keeps Dashboards out of the home sidebar even with the flag on (workspace: %s)',
    async (slug) => {
      mocks.enableDashboard = true;
      mocks.activeWorkspaceSlug = slug as typeof mocks.activeWorkspaceSlug;
      expect(await dashboardItem()).toBeUndefined();
    },
  );

  const goalsItem = async () => {
    const { useNavLayout } = await import('./useNavLayout');
    const { result } = renderHook(() => useNavLayout());
    return result.current.topNavItems.find((item) => item.key === 'goals');
  };

  it.each([null, 'acme'])('merges Goals into Tasks (workspace: %s)', async (slug) => {
    mocks.activeWorkspaceSlug = slug as typeof mocks.activeWorkspaceSlug;
    expect(await goalsItem()).toBeUndefined();

    const { useNavLayout } = await import('./useNavLayout');
    const { result } = renderHook(() => useNavLayout());
    const tasks = result.current.topNavItems.find((item) => item.key === 'tasks');
    expect(tasks?.additionalActiveTabs).toEqual(['goals', 'goal', 'task']);
  });

  it('always lists Projects, right after Tasks', async () => {
    const { useNavLayout } = await import('./useNavLayout');
    const { result } = renderHook(() => useNavLayout());
    const items = result.current.topNavItems;
    const index = items.findIndex((item) => item.key === 'project');

    expect(items[index]).toMatchObject({ activeTab: 'projects', url: '/projects' });
    expect(items[index].hidden).toBeFalsy();
    expect(items[index - 1].key).toBe('tasks');
  });

  it('keeps Memory visible in personal mode', async () => {
    const { useNavLayout } = await import('./useNavLayout');
    const { result } = renderHook(() => useNavLayout());

    const memoryItem = result.current.bottomMenuItems.find((item) => item.key === 'memory');

    expect(memoryItem?.hidden).not.toBe(true);
  });

  it('does not list Pages, which now lives in Docs', async () => {
    const { useNavLayout } = await import('./useNavLayout');
    const { result } = renderHook(() => useNavLayout());

    const navKeys = [...result.current.topNavItems, ...result.current.bottomMenuItems].map(
      (item) => item.key,
    );

    expect(navKeys).not.toContain('pages');
    expect(navKeys).toContain('resource');
  });

  it('lists Skills and Memory in a workspace too', async () => {
    mocks.activeWorkspaceSlug = 'lobe-team';

    const { useNavLayout } = await import('./useNavLayout');
    const { result } = renderHook(() => useNavLayout());
    const byKey = (key: string) => result.current.bottomMenuItems.find((item) => item.key === key);

    expect(byKey('skills')).toMatchObject({ url: '/skills' });
    expect(byKey('skills')?.hidden).toBeFalsy();
    // Keyed apart from the retired `memory` layout id; active on `/memory/*`.
    expect(byKey('memories')).toMatchObject({ activeTab: 'memory', url: '/memory' });
    expect(byKey('memories')?.hidden).toBeFalsy();
  });

  it('inserts business nav items directly after Home', async () => {
    mocks.businessNavItems = [
      {
        activeTab: 'apps/companion',
        icon: () => 'companion',
        key: 'companion',
        title: 'Companion',
        url: '/apps/companion',
      },
    ];

    const { useNavLayout } = await import('./useNavLayout');
    const { result } = renderHook(() => useNavLayout());
    const keys = result.current.topNavItems.map((item) => item.key);

    expect(keys.slice(0, 4)).toEqual(['search', 'home', 'companion', 'tasks']);
  });
});
