import type { DeviceListItem, DeviceScope } from '@lobechat/types';
import { isCodingPlanDevice, isManagedCloudDevice } from '@lobechat/types';
import { useState } from 'react';

import type { ManagedDeviceCountQuota } from '@/business/client/hooks/useManagedDeviceQuota';
import {
  matchesVisibilityFilter,
  type VisibilityFilterValue,
} from '@/components/VisibilityFilter/filter';

import { matchesDeviceSearch, normalizeDeviceSearch } from './deviceSearch';

export type DeviceTab = 'cloud' | 'codingPlan' | 'own' | 'private' | 'usage';

interface DeviceListFilterOptions {
  /** Which device pool this list manages (`workspace` splits own devices into public vs private tabs). */
  scope: DeviceScope;
}

interface ResolveDeviceTabsInput {
  codingPlanCount?: number;
  managedCount: number;
  ownCount: number;
  pickedTab?: DeviceTab;
  privateCount: number;
  scope: DeviceScope;
  /** Whether the dedicated managed-device Usage tab is enabled for this scope. */
  showUsageTab?: boolean;
}

export interface ResolvedDeviceTabs {
  activeTab: DeviceTab;
  availableTabs: DeviceTab[];
  hasTabs: boolean;
}

/**
 * Determine which device tabs are shown and which tab is active.
 * - Coding Plan devices get their own tab whenever present so the Cloud tab
 *   stays aligned 1:1 with the subscription cloud-machine quota.
 * - Personal scope: shows tabs when more than one device group exists (or when
 *   the Usage tab is enabled).
 * - Workspace scope: once any self-hosted device exists (public or private),
 *   always separates shared self-hosted servers (`own`, counted against the
 *   workspace quota) from the caller's private devices (`private`, unlimited),
 *   with Cloud / Coding Plan tabs first when present.
 */
export const resolveDeviceTabs = ({
  codingPlanCount = 0,
  managedCount,
  ownCount,
  pickedTab,
  privateCount,
  scope,
  showUsageTab = false,
}: ResolveDeviceTabsInput): ResolvedDeviceTabs => {
  if (scope === 'personal') {
    const deviceTabs: DeviceTab[] = [
      ...(managedCount > 0 ? (['cloud'] as const) : []),
      ...(codingPlanCount > 0 ? (['codingPlan'] as const) : []),
      ...(ownCount > 0 ? (['own'] as const) : []),
    ];
    const baseTabs: DeviceTab[] =
      deviceTabs.length > 1
        ? deviceTabs
        : showUsageTab
          ? deviceTabs.length === 1
            ? deviceTabs
            : ['cloud']
          : [];
    const availableTabs: DeviceTab[] = showUsageTab ? [...baseTabs, 'usage'] : baseTabs;
    const hasTabs = availableTabs.length > 1;
    const defaultTab: DeviceTab =
      managedCount > 0
        ? 'cloud'
        : codingPlanCount > 0
          ? 'codingPlan'
          : ownCount > 0
            ? 'own'
            : 'cloud';
    const activeTab =
      hasTabs && pickedTab && availableTabs.includes(pickedTab) ? pickedTab : defaultTab;

    return { activeTab, availableTabs, hasTabs };
  }

  const hasAnyOwn = ownCount > 0 || privateCount > 0;
  const cloudTabs: DeviceTab[] = [
    ...(managedCount > 0 ? (['cloud'] as const) : []),
    ...(codingPlanCount > 0 ? (['codingPlan'] as const) : []),
  ];
  const baseTabs: DeviceTab[] = hasAnyOwn
    ? [...cloudTabs, 'own', 'private']
    : cloudTabs.length > 1
      ? cloudTabs
      : showUsageTab
        ? cloudTabs.length === 1
          ? cloudTabs
          : ['cloud']
        : [];
  const availableTabs: DeviceTab[] = showUsageTab ? [...baseTabs, 'usage'] : baseTabs;
  const hasTabs = availableTabs.length > 1;
  const defaultTab: DeviceTab =
    managedCount > 0
      ? 'cloud'
      : codingPlanCount > 0
        ? 'codingPlan'
        : ownCount > 0
          ? 'own'
          : privateCount > 0
            ? 'private'
            : 'cloud';
  const activeTab =
    hasTabs && pickedTab && availableTabs.includes(pickedTab) ? pickedTab : defaultTab;

  return { activeTab, availableTabs, hasTabs };
};

export interface ManagedQuotaPill {
  full: boolean;
  hasLimit: boolean;
  label: number | string;
}

/**
 * Derive the Cloud tab's count pill and full-quota indicator.
 * A `0/0` quota (a plan without included cloud machines, with only separately
 * provisioned devices in the list) falls back to the plain count instead of
 * rendering `0/0` as quota-exhausted.
 */
export const resolveManagedQuotaPill = ({
  filteredCount,
  isFiltering,
  quota,
}: {
  filteredCount: number;
  isFiltering: boolean;
  quota?: ManagedDeviceCountQuota;
}): ManagedQuotaPill => {
  const hasLimit =
    quota?.limit !== null && quota?.limit !== undefined && (quota.limit > 0 || quota.count > 0);
  const full = !isFiltering && hasLimit && quota.count >= quota.limit!;
  const label = !isFiltering && hasLimit ? `${quota.count}/${quota.limit}` : filteredCount;

  return { full, hasLimit, label };
};

const isPlanManagedDevice = (device: DeviceListItem) =>
  isManagedCloudDevice(device) && !isCodingPlanDevice(device);

/**
 * Partition and filter the device list for `DeviceManager`:
 * - Keyword search applies across every tab so tab pills reflect matches.
 * - Managed cloud devices split into subscription-plan machines (`managedDevices`,
 *   aligned 1:1 with the Cloud tab quota pill) and Coding Plan machines
 *   (`codingPlanDevices`, which do not consume the subscription device quota).
 * - In workspace scope, self-hosted devices split into public collaborative
 *   servers (`ownDevices`, aligned 1:1 with the workspace own-device quota) and
 *   the caller's private devices (`privateDevices`, unlimited). The visibility
 *   filter therefore applies only to managed cloud tabs, which can hold both
 *   public and private machines.
 */
export const useDeviceListFilter = (
  devices: DeviceListItem[],
  { scope }: DeviceListFilterOptions,
) => {
  const isWorkspace = scope === 'workspace';
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilterValue>('all');
  const [keyword, setKeyword] = useState('');

  const isSearching = normalizeDeviceSearch(keyword).length > 0;
  const searchedDevices = devices.filter((device) => matchesDeviceSearch(device, keyword));

  const managedCount = devices.filter(isPlanManagedDevice).length;
  const codingPlanCount = devices.filter(isCodingPlanDevice).length;
  const ownCount = devices.filter(
    (device) => !isManagedCloudDevice(device) && (!isWorkspace || device.visibility === 'public'),
  ).length;
  const privateCount = isWorkspace
    ? devices.filter((device) => !isManagedCloudDevice(device) && device.visibility !== 'public')
        .length
    : 0;

  const managedDevices = searchedDevices.filter(
    (device) =>
      isPlanManagedDevice(device) &&
      (!isWorkspace || matchesVisibilityFilter(device.visibility === 'private', visibilityFilter)),
  );
  const codingPlanDevices = searchedDevices.filter(
    (device) =>
      isCodingPlanDevice(device) &&
      (!isWorkspace || matchesVisibilityFilter(device.visibility === 'private', visibilityFilter)),
  );
  const ownDevices = searchedDevices.filter(
    (device) => !isManagedCloudDevice(device) && (!isWorkspace || device.visibility === 'public'),
  );
  const privateDevices = isWorkspace
    ? searchedDevices.filter(
        (device) => !isManagedCloudDevice(device) && device.visibility !== 'public',
      )
    : [];

  const visibleDevices = [
    ...managedDevices,
    ...codingPlanDevices,
    ...ownDevices,
    ...privateDevices,
  ];
  const emptyKind: 'search' | 'visibility' = isSearching ? 'search' : 'visibility';

  return {
    codingPlanCount,
    codingPlanDevices,
    emptyKind,
    isSearching,
    keyword,
    managedCount,
    managedDevices,
    ownCount,
    ownDevices,
    privateCount,
    privateDevices,
    setKeyword,
    setVisibilityFilter,
    visibilityFilter,
    visibleDevices,
  };
};
