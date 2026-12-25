import type { DeviceListItem, WorkspacePrivateDeviceItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { useState } from 'react';

import {
  matchesVisibilityFilter,
  type VisibilityFilterValue,
} from '@/components/VisibilityFilter/filter';

import {
  matchesDeviceSearch,
  matchesPrivateDeviceSearch,
  normalizeDeviceSearch,
} from './deviceSearch';

interface DeviceListFilterOptions {
  /** Workspace admins/owners only: other members' redacted private devices. */
  privateDevices?: WorkspacePrivateDeviceItem[];
  /** Workspace lists only: whether the private / shared filter applies. */
  visibility: boolean;
}

/**
 * The device list's toolbar filters: the workspace visibility filter and the
 * keyword search, stacked. `emptyKind` names which empty state a list the
 * filters left empty shows — a search miss offers to clear the search instead
 * of the visibility filter's generic "nothing matches".
 */
export const useDeviceListFilter = (
  devices: DeviceListItem[],
  { privateDevices = [], visibility }: DeviceListFilterOptions,
) => {
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilterValue>('all');
  const [keyword, setKeyword] = useState('');

  const visibleDevices = devices.filter(
    (device) =>
      (!visibility || matchesVisibilityFilter(device.visibility === 'private', visibilityFilter)) &&
      matchesDeviceSearch(device, keyword),
  );
  const visiblePrivateDevices = privateDevices.filter(
    (device) =>
      (!visibility || matchesVisibilityFilter(true, visibilityFilter)) &&
      matchesPrivateDeviceSearch(device, keyword),
  );
  const emptyKind: 'search' | 'visibility' =
    normalizeDeviceSearch(keyword).length > 0 ? 'search' : 'visibility';

  const managedCount =
    devices.filter(isManagedCloudDevice).length +
    privateDevices.filter((device) => device.isManaged).length;
  const totalCount = devices.length + privateDevices.length;

  return {
    emptyKind,
    keyword,
    managedCount,
    managedDevices: visibleDevices.filter(isManagedCloudDevice),
    ownDevices: visibleDevices.filter((device) => !isManagedCloudDevice(device)),
    privateManagedDevices: visiblePrivateDevices.filter((device) => device.isManaged),
    privateOwnDevices: visiblePrivateDevices.filter((device) => !device.isManaged),
    setKeyword,
    setVisibilityFilter,
    totalCount,
    visibilityFilter,
    visibleCount: visibleDevices.length + visiblePrivateDevices.length,
    visibleDevices,
    visiblePrivateDevices,
  };
};
