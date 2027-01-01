import type { DeviceListItem } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  resolveDeviceTabs,
  resolveManagedQuotaPill,
  useDeviceListFilter,
} from './useDeviceListFilter';

const device = (
  deviceId: string,
  friendlyName: string,
  hostname: string,
  visibility: DeviceListItem['visibility'],
  overrides: Partial<DeviceListItem> = {},
) =>
  ({
    deviceId,
    enroller: null,
    friendlyName,
    hostname,
    platform: 'linux',
    scope: 'workspace',
    visibility,
    ...overrides,
  }) as DeviceListItem;

const cloudPublic = device('cloud-pub', 'Shared Cloud', 'cloud-01', 'public', {
  identitySource: 'managed-cloud-device',
});
const cloudPrivate = device('cloud-priv', 'My Cloud', 'cloud-02', 'private', {
  identitySource: 'managed-cloud-device',
});
const codingPlanPublic = device('cp-pub', 'Coding Plan Shared', 'cp-01', 'public', {
  identitySource: 'managed-cloud-device',
  metadata: { source: 'coding-plan' },
});
const codingPlanPrivate = device('cp-priv', 'Coding Plan Private', 'cp-02', 'private', {
  identitySource: 'managed-cloud-device',
  metadata: { source: 'coding-plan' },
});
const ownPublic = device('a', 'Build Server', 'ci-runner-01', 'public');
const ownPrivate1 = device('b', 'Design Mac', 'design-mbp', 'private');
const ownPrivate2 = device('c', 'GPU Box', 'ci-runner-02', 'private');

const workspaceDevices = [cloudPublic, cloudPrivate, ownPublic, ownPrivate1, ownPrivate2];
const names = (list: DeviceListItem[]) => list.map((d) => d.friendlyName);

describe('useDeviceListFilter', () => {
  it('splits workspace devices into cloud, public self-hosted, and private personal pools', () => {
    const ghost = device('ghost-1', 'Transient Laptop', 'tmp-host', null, { registered: false });
    const { result } = renderHook(() =>
      useDeviceListFilter([...workspaceDevices, ghost], { scope: 'workspace' }),
    );

    expect(result.current.managedCount).toBe(2);
    expect(result.current.ownCount).toBe(1);
    expect(result.current.privateCount).toBe(3);

    expect(names(result.current.managedDevices)).toEqual(['Shared Cloud', 'My Cloud']);
    expect(names(result.current.ownDevices)).toEqual(['Build Server']);
    expect(names(result.current.privateDevices)).toEqual([
      'Design Mac',
      'GPU Box',
      'Transient Laptop',
    ]);
  });

  it('keeps inventory counts stable and searches across all three workspace pools', () => {
    const { result } = renderHook(() =>
      useDeviceListFilter(workspaceDevices, { scope: 'workspace' }),
    );

    act(() => result.current.setKeyword('CI-RUNNER'));
    expect(result.current.isSearching).toBe(true);
    expect(result.current.managedCount).toBe(2);
    expect(result.current.ownCount).toBe(1);
    expect(result.current.privateCount).toBe(2);
    expect(names(result.current.managedDevices)).toEqual([]);
    expect(names(result.current.ownDevices)).toEqual(['Build Server']);
    expect(names(result.current.privateDevices)).toEqual(['GPU Box']);

    act(() => result.current.setKeyword(''));
    expect(result.current.isSearching).toBe(false);
    expect(result.current.visibleDevices).toHaveLength(5);
  });

  it('applies the workspace visibility filter only to managed cloud devices', () => {
    const { result } = renderHook(() =>
      useDeviceListFilter(workspaceDevices, { scope: 'workspace' }),
    );

    act(() => result.current.setVisibilityFilter('private'));
    expect(names(result.current.managedDevices)).toEqual(['My Cloud']);
    // Public self-hosted and private personal tabs stay untouched by the cloud visibility filter.
    expect(names(result.current.ownDevices)).toEqual(['Build Server']);
    expect(names(result.current.privateDevices)).toEqual(['Design Mac', 'GPU Box']);

    act(() => result.current.setVisibilityFilter('workspace'));
    expect(names(result.current.managedDevices)).toEqual(['Shared Cloud']);
    expect(names(result.current.ownDevices)).toEqual(['Build Server']);
    expect(names(result.current.privateDevices)).toEqual(['Design Mac', 'GPU Box']);
  });

  it('keeps all non-managed devices in ownDevices and ignores visibility in personal scope', () => {
    const personalDevices = [
      device('p-cloud', 'Personal Cloud', 'p-cloud-01', null, {
        identitySource: 'managed-cloud-device',
        scope: 'personal',
      }),
      device('p-1', 'Workstation', 'mac-studio', null, { scope: 'personal' }),
      device('p-2', 'Home Server', 'ubuntu-box', null, { scope: 'personal' }),
    ];

    const { result } = renderHook(() =>
      useDeviceListFilter(personalDevices, { scope: 'personal' }),
    );

    expect(result.current.managedCount).toBe(1);
    expect(result.current.ownCount).toBe(2);
    expect(result.current.privateCount).toBe(0);
    expect(result.current.privateDevices).toEqual([]);

    act(() => result.current.setVisibilityFilter('private'));
    expect(names(result.current.managedDevices)).toEqual(['Personal Cloud']);
    expect(names(result.current.ownDevices)).toEqual(['Workstation', 'Home Server']);
  });

  it('separates coding-plan cloud devices from subscription cloud machines and filters them cleanly', () => {
    const { result } = renderHook(() =>
      useDeviceListFilter([...workspaceDevices, codingPlanPublic, codingPlanPrivate], {
        scope: 'workspace',
      }),
    );

    expect(result.current.managedCount).toBe(2);
    expect(result.current.codingPlanCount).toBe(2);
    expect(names(result.current.managedDevices)).toEqual(['Shared Cloud', 'My Cloud']);
    expect(names(result.current.codingPlanDevices)).toEqual([
      'Coding Plan Shared',
      'Coding Plan Private',
    ]);

    act(() => result.current.setVisibilityFilter('private'));
    expect(names(result.current.managedDevices)).toEqual(['My Cloud']);
    expect(names(result.current.codingPlanDevices)).toEqual(['Coding Plan Private']);

    act(() => result.current.setVisibilityFilter('all'));
    act(() => result.current.setKeyword('cp-01'));
    expect(result.current.codingPlanCount).toBe(2);
    expect(names(result.current.codingPlanDevices)).toEqual(['Coding Plan Shared']);
    expect(names(result.current.managedDevices)).toEqual([]);
  });

  it('reports a search miss as the search empty state, not the filter one', () => {
    const { result } = renderHook(() =>
      useDeviceListFilter(workspaceDevices, { scope: 'workspace' }),
    );

    act(() => result.current.setKeyword('nope'));
    expect(result.current.visibleDevices).toEqual([]);
    expect(result.current.emptyKind).toBe('search');

    act(() => {
      result.current.setKeyword('   ');
      result.current.setVisibilityFilter('private');
    });
    expect(result.current.emptyKind).toBe('visibility');
  });
});

describe('resolveDeviceTabs', () => {
  it('shows tabs in personal scope only when both cloud and own devices exist', () => {
    expect(
      resolveDeviceTabs({ managedCount: 0, ownCount: 2, privateCount: 0, scope: 'personal' }),
    ).toEqual({ activeTab: 'own', availableTabs: [], hasTabs: false });

    expect(
      resolveDeviceTabs({ managedCount: 2, ownCount: 0, privateCount: 0, scope: 'personal' }),
    ).toEqual({ activeTab: 'cloud', availableTabs: [], hasTabs: false });

    expect(
      resolveDeviceTabs({ managedCount: 2, ownCount: 3, privateCount: 0, scope: 'personal' }),
    ).toEqual({ activeTab: 'cloud', availableTabs: ['cloud', 'own'], hasTabs: true });

    expect(
      resolveDeviceTabs({
        managedCount: 2,
        ownCount: 3,
        pickedTab: 'own',
        privateCount: 0,
        scope: 'personal',
      }),
    ).toEqual({ activeTab: 'own', availableTabs: ['cloud', 'own'], hasTabs: true });

    expect(
      resolveDeviceTabs({
        managedCount: 2,
        ownCount: 3,
        pickedTab: 'private',
        privateCount: 0,
        scope: 'personal',
      }),
    ).toEqual({ activeTab: 'cloud', availableTabs: ['cloud', 'own'], hasTabs: true });
  });

  it('hides tabs in workspace scope when only cloud machines exist', () => {
    expect(
      resolveDeviceTabs({ managedCount: 3, ownCount: 0, privateCount: 0, scope: 'workspace' }),
    ).toEqual({ activeTab: 'cloud', availableTabs: [], hasTabs: false });
  });

  it('shows Cloud, Self-hosted, and Personal tabs in workspace when cloud and any own device exist', () => {
    expect(
      resolveDeviceTabs({ managedCount: 2, ownCount: 4, privateCount: 2, scope: 'workspace' }),
    ).toEqual({
      activeTab: 'cloud',
      availableTabs: ['cloud', 'own', 'private'],
      hasTabs: true,
    });

    // Even when one of the self-hosted pools is currently empty, both tabs stay
    // visible so publishing or making private never shifts the tab bar.
    expect(
      resolveDeviceTabs({ managedCount: 2, ownCount: 0, privateCount: 2, scope: 'workspace' }),
    ).toEqual({
      activeTab: 'cloud',
      availableTabs: ['cloud', 'own', 'private'],
      hasTabs: true,
    });
  });

  it('shows Self-hosted and Personal tabs when no cloud machines exist, defaulting to the non-empty pool', () => {
    expect(
      resolveDeviceTabs({ managedCount: 0, ownCount: 3, privateCount: 0, scope: 'workspace' }),
    ).toEqual({ activeTab: 'own', availableTabs: ['own', 'private'], hasTabs: true });

    expect(
      resolveDeviceTabs({ managedCount: 0, ownCount: 0, privateCount: 2, scope: 'workspace' }),
    ).toEqual({ activeTab: 'private', availableTabs: ['own', 'private'], hasTabs: true });
  });

  it('falls back when a picked tab disappears and keeps the tab when its count drops to zero', () => {
    // Last cloud machine removed while viewing Cloud -> falls back to Own.
    expect(
      resolveDeviceTabs({
        managedCount: 0,
        ownCount: 2,
        pickedTab: 'cloud',
        privateCount: 1,
        scope: 'workspace',
      }),
    ).toEqual({ activeTab: 'own', availableTabs: ['own', 'private'], hasTabs: true });

    // Last personal device published to workspace -> stays on Personal tab (now empty).
    expect(
      resolveDeviceTabs({
        managedCount: 1,
        ownCount: 1,
        pickedTab: 'private',
        privateCount: 0,
        scope: 'workspace',
      }),
    ).toEqual({
      activeTab: 'private',
      availableTabs: ['cloud', 'own', 'private'],
      hasTabs: true,
    });
  });

  it('appends the dedicated usage tab when enabled across workspace and personal pools', () => {
    expect(
      resolveDeviceTabs({
        managedCount: 2,
        ownCount: 1,
        privateCount: 1,
        scope: 'workspace',
        showUsageTab: true,
      }),
    ).toEqual({
      activeTab: 'cloud',
      availableTabs: ['cloud', 'own', 'private', 'usage'],
      hasTabs: true,
    });

    expect(
      resolveDeviceTabs({
        managedCount: 2,
        ownCount: 0,
        pickedTab: 'usage',
        privateCount: 0,
        scope: 'workspace',
        showUsageTab: true,
      }),
    ).toEqual({
      activeTab: 'usage',
      availableTabs: ['cloud', 'usage'],
      hasTabs: true,
    });

    expect(
      resolveDeviceTabs({
        managedCount: 0,
        ownCount: 0,
        pickedTab: 'usage',
        privateCount: 0,
        scope: 'workspace',
        showUsageTab: true,
      }),
    ).toEqual({
      activeTab: 'usage',
      availableTabs: ['cloud', 'usage'],
      hasTabs: true,
    });

    expect(
      resolveDeviceTabs({
        managedCount: 1,
        ownCount: 0,
        pickedTab: 'usage',
        privateCount: 0,
        scope: 'personal',
        showUsageTab: true,
      }),
    ).toEqual({
      activeTab: 'usage',
      availableTabs: ['cloud', 'usage'],
      hasTabs: true,
    });
  });

  it('shows a dedicated Coding Plan tab only when coding-plan devices exist', () => {
    // Workspace with cloud, coding-plan, own, private, and usage tabs.
    expect(
      resolveDeviceTabs({
        codingPlanCount: 2,
        managedCount: 13,
        ownCount: 10,
        privateCount: 1,
        scope: 'workspace',
        showUsageTab: true,
      }),
    ).toEqual({
      activeTab: 'cloud',
      availableTabs: ['cloud', 'codingPlan', 'own', 'private', 'usage'],
      hasTabs: true,
    });

    // Workspace with coding-plan devices and no regular cloud machines.
    expect(
      resolveDeviceTabs({
        codingPlanCount: 2,
        managedCount: 0,
        ownCount: 0,
        privateCount: 0,
        scope: 'workspace',
        showUsageTab: true,
      }),
    ).toEqual({
      activeTab: 'codingPlan',
      availableTabs: ['codingPlan', 'usage'],
      hasTabs: true,
    });

    // Workspace with both cloud and coding-plan devices and no own/usage tabs.
    expect(
      resolveDeviceTabs({
        codingPlanCount: 1,
        managedCount: 2,
        ownCount: 0,
        privateCount: 0,
        scope: 'workspace',
        showUsageTab: false,
      }),
    ).toEqual({
      activeTab: 'cloud',
      availableTabs: ['cloud', 'codingPlan'],
      hasTabs: true,
    });

    // Personal scope with coding-plan + own + usage.
    expect(
      resolveDeviceTabs({
        codingPlanCount: 1,
        managedCount: 0,
        ownCount: 2,
        privateCount: 0,
        scope: 'personal',
        showUsageTab: true,
      }),
    ).toEqual({
      activeTab: 'codingPlan',
      availableTabs: ['codingPlan', 'own', 'usage'],
      hasTabs: true,
    });

    // Personal scope with only coding-plan devices and no usage tab hides the tab bar
    // while keeping codingPlan active so the cards render.
    expect(
      resolveDeviceTabs({
        codingPlanCount: 1,
        managedCount: 0,
        ownCount: 0,
        privateCount: 0,
        scope: 'personal',
        showUsageTab: false,
      }),
    ).toEqual({
      activeTab: 'codingPlan',
      availableTabs: [],
      hasTabs: false,
    });

    // When the last coding-plan device disappears while selected, fall back cleanly.
    expect(
      resolveDeviceTabs({
        codingPlanCount: 0,
        managedCount: 2,
        ownCount: 1,
        pickedTab: 'codingPlan',
        privateCount: 0,
        scope: 'workspace',
        showUsageTab: true,
      }),
    ).toEqual({
      activeTab: 'cloud',
      availableTabs: ['cloud', 'own', 'private', 'usage'],
      hasTabs: true,
    });
  });
});

describe('resolveManagedQuotaPill', () => {
  it('formats count/limit and marks full when count reaches a positive limit', () => {
    expect(
      resolveManagedQuotaPill({
        filteredCount: 3,
        isFiltering: false,
        quota: { count: 1, limit: 3 },
      }),
    ).toEqual({ full: false, hasLimit: true, label: '1/3' });

    expect(
      resolveManagedQuotaPill({
        filteredCount: 4,
        isFiltering: false,
        quota: { count: 3, limit: 3 },
      }),
    ).toEqual({ full: true, hasLimit: true, label: '3/3' });
  });

  it('shows 0/limit without marking full when only separately provisioned devices exist', () => {
    expect(
      resolveManagedQuotaPill({
        filteredCount: 2,
        isFiltering: false,
        quota: { count: 0, limit: 3 },
      }),
    ).toEqual({ full: false, hasLimit: true, label: '0/3' });
  });

  it('falls back to the plain device count for a 0/0 quota instead of marking it full', () => {
    expect(
      resolveManagedQuotaPill({
        filteredCount: 2,
        isFiltering: false,
        quota: { count: 0, limit: 0 },
      }),
    ).toEqual({ full: false, hasLimit: false, label: 2 });
  });

  it('keeps full state when a downgraded scope still holds plan-counted devices over a 0 limit', () => {
    expect(
      resolveManagedQuotaPill({
        filteredCount: 2,
        isFiltering: false,
        quota: { count: 1, limit: 0 },
      }),
    ).toEqual({ full: true, hasLimit: true, label: '1/0' });
  });

  it('falls back to filteredCount when quota is absent, unlimited, or actively filtered', () => {
    expect(
      resolveManagedQuotaPill({
        filteredCount: 2,
        isFiltering: false,
        quota: undefined,
      }),
    ).toEqual({ full: false, hasLimit: false, label: 2 });

    expect(
      resolveManagedQuotaPill({
        filteredCount: 2,
        isFiltering: false,
        quota: { count: 1, limit: null },
      }),
    ).toEqual({ full: false, hasLimit: false, label: 2 });

    expect(
      resolveManagedQuotaPill({
        filteredCount: 1,
        isFiltering: true,
        quota: { count: 3, limit: 3 },
      }),
    ).toEqual({ full: false, hasLimit: true, label: 1 });
  });
});
