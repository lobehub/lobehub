import type { DeviceListItem, DeviceScope } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { useState } from 'react';

import type { ManagedDeviceCountQuota } from '@/business/client/hooks/useManagedDeviceQuota';
import {
  matchesVisibilityFilter,
  type VisibilityFilterValue,
} from '@/components/VisibilityFilter/filter';

import { matchesDeviceSearch, normalizeDeviceSearch } from './deviceSearch';

export type DeviceTab = 'cloud' | 'own' | 'private' | 'usage';

interface DeviceListFilterOptions {
  /** Which device pool this list manages (`workspace` splits own devices into public vs private tabs). */
  scope: DeviceScope;
}

interface ResolveDeviceTabsInput {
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
 * - Personal scope: shows Cloud + Self-hosted tabs only when both kinds exist.
 * - Workspace scope: once any self-hosted device exists (public or private),
 *   always separates shared self-hosted servers (`own`, counted against the
 *   workspace quota) from the caller's private devices (`private`, unlimited),
 *   with Cloud machines first when present.
 */
export const resolveDeviceTabs = ({
  managedCount,
  ownCount,
  pickedTab,
  privateCount,
  scope,
  showUsageTab = false,
}: ResolveDeviceTabsInput): ResolvedDeviceTabs => {
  if (scope === 'personal') {
    const baseTabs: DeviceTab[] =
      managedCount > 0 && ownCount > 0
        ? ['cloud', 'own']
        : showUsageTab
          ? [managedCount > 0 || ownCount === 0 ? 'cloud' : 'own']
          : [];
    const availableTabs: DeviceTab[] = showUsageTab ? [...baseTabs, 'usage'] : baseTabs;
    const hasTabs = availableTabs.length > 1;
    const defaultTab: DeviceTab = managedCount > 0 ? 'cloud' : ownCount > 0 ? 'own' : 'cloud';
    const activeTab =
      hasTabs && pickedTab && availableTabs.includes(pickedTab) ? pickedTab : defaultTab;

    return { activeTab, availableTabs, hasTabs };
  }

  const hasAnyOwn = ownCount > 0 || privateCount > 0;
  const baseTabs: DeviceTab[] = hasAnyOwn
    ? managedCount > 0
      ? ['cloud', 'own', 'private']
      : ['own', 'private']
    : showUsageTab
      ? ['cloud']
      : [];
  const availableTabs: DeviceTab[] = showUsageTab ? [...baseTabs, 'usage'] : baseTabs;
  const hasTabs = availableTabs.length > 1;
  const defaultTab: DeviceTab =
    managedCount > 0 ? 'cloud' : ownCount > 0 ? 'own' : privateCount > 0 ? 'private' : 'cloud';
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

/**
 * Partition and filter the device list for `DeviceManager`:
 * - Keyword search applies across every tab so tab pills reflect matches.
 * - In workspace scope, self-hosted devices split into public collaborative
 *   servers (`ownDevices`, aligned 1:1 with the workspace own-device quota) and
 *   the caller's private devices (`privateDevices`, unlimited). The visibility
 *   filter therefore applies only to managed cloud devices, which can still be
 *   either public or private inside the Cloud tab.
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

  const managedCount = devices.filter(isManagedCloudDevice).length;
  const ownCount = devices.filter(
    (device) => !isManagedCloudDevice(device) && (!isWorkspace || device.visibility === 'public'),
  ).length;
  const privateCount = isWorkspace
    ? devices.filter((device) => !isManagedCloudDevice(device) && device.visibility !== 'public')
        .length
    : 0;

  const managedDevices = searchedDevices.filter(
    (device) =>
      isManagedCloudDevice(device) &&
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

  const visibleDevices = [...managedDevices, ...ownDevices, ...privateDevices];
  const emptyKind: 'search' | 'visibility' = isSearching ? 'search' : 'visibility';

  return {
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
