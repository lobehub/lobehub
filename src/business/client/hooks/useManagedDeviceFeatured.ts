import type { DeviceScope } from '@lobechat/types';

/**
 * Whether managed cloud devices take the primary slot in the device list
 * (empty-state hero, list banner, and primary toolbar action) for `scope`.
 *
 * Always `false` in the open-source build; downstream builds override this
 * module through `@/business/...`.
 */
export const useManagedDeviceFeatured = (_scope: DeviceScope): boolean => false;
