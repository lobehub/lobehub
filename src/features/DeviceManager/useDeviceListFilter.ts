import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { useState } from 'react';

import {
  matchesVisibilityFilter,
  type VisibilityFilterValue,
} from '@/components/VisibilityFilter/filter';

import { matchesDeviceSearch, normalizeDeviceSearch } from './deviceSearch';

interface DeviceListFilterOptions {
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
  { visibility }: DeviceListFilterOptions,
) => {
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilterValue>('all');
  const [keyword, setKeyword] = useState('');

  const visibleDevices = devices.filter(
    (device) =>
      (!visibility || matchesVisibilityFilter(device.visibility === 'private', visibilityFilter)) &&
      matchesDeviceSearch(device, keyword),
  );
  const emptyKind: 'search' | 'visibility' =
    normalizeDeviceSearch(keyword).length > 0 ? 'search' : 'visibility';

  return {
    emptyKind,
    keyword,
    managedCount: devices.filter(isManagedCloudDevice).length,
    managedDevices: visibleDevices.filter(isManagedCloudDevice),
    ownDevices: visibleDevices.filter((device) => !isManagedCloudDevice(device)),
    setKeyword,
    setVisibilityFilter,
    visibilityFilter,
    visibleDevices,
  };
};
