import type { DeviceListItem, DeviceScope } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { useState } from 'react';

import {
  matchesVisibilityFilter,
  type VisibilityFilterValue,
} from '@/components/VisibilityFilter/filter';

import { matchesDeviceSearch, normalizeDeviceSearch } from './deviceSearch';

export type DeviceTab = 'cloud' | 'own' | 'private';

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
}: ResolveDeviceTabsInput): ResolvedDeviceTabs => {
  if (scope === 'personal') {
    const hasTabs = managedCount > 0 && ownCount > 0;
    const availableTabs: DeviceTab[] = hasTabs ? ['cloud', 'own'] : [];
    const defaultTab: DeviceTab = managedCount > 0 ? 'cloud' : 'own';
    const activeTab =
      hasTabs && pickedTab && availableTabs.includes(pickedTab) ? pickedTab : defaultTab;

    return { activeTab, availableTabs, hasTabs };
  }

  const hasAnyOwn = ownCount > 0 || privateCount > 0;
  const availableTabs: DeviceTab[] = !hasAnyOwn
    ? []
    : managedCount > 0
      ? ['cloud', 'own', 'private']
      : ['own', 'private'];
  const defaultTab: DeviceTab = managedCount > 0 ? 'cloud' : ownCount > 0 ? 'own' : 'private';
  const activeTab =
    hasAnyOwn && pickedTab && availableTabs.includes(pickedTab) ? pickedTab : defaultTab;

  return { activeTab, availableTabs, hasTabs: hasAnyOwn };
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
