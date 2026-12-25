import { mutate } from '@/libs/swr';
import { getDeviceStoreState } from '@/store/device';

import { OWN_DEVICE_QUOTA_KEY } from './useOwnDeviceQuota';
import { WORKSPACE_PRIVATE_DEVICES_KEY } from './useWorkspacePrivateDevices';

/**
 * Re-fetch the device list. It lives in the device store's replica, which is
 * partitioned by user + workspace, so this refreshes whichever pool is active.
 */
export const refreshDeviceList = () => getDeviceStoreState().refreshDevices();

/**
 * Revalidate cached own-device quota entries across scopes after adding,
 * sharing, or removing a device so the connect wizard and list pill stay in sync.
 */
export const refreshOwnDeviceQuota = () =>
  mutate((key) => Array.isArray(key) && key[0] === OWN_DEVICE_QUOTA_KEY);

/**
 * Revalidate the admin's redacted list of other members' private workspace
 * devices after removing one or changing a workspace device's visibility.
 */
export const refreshWorkspacePrivateDevices = () =>
  mutate((key) => Array.isArray(key) && key[0] === WORKSPACE_PRIVATE_DEVICES_KEY);
