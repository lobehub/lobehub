import type { SWRConfiguration } from 'swr';

import { useClientDataSWR } from '@/libs/swr';
import { deviceService } from '@/services/device';

export const OWN_DEVICE_QUOTA_KEY = 'device/ownDeviceQuota';

export interface OwnDeviceQuota {
  count: number;
  limit: number | null;
}

/** Whether the pool has reached or exceeded its plan limit (`limit: null` = unlimited). */
export const isOwnDeviceQuotaFull = (
  quota: OwnDeviceQuota | undefined,
): quota is { count: number; limit: number } =>
  !!quota && quota.limit !== null && quota.count >= quota.limit;

/**
 * Own-device usage against the active pool's plan limit (`limit: null` when no
 * limit applies, e.g. the open-source build). Shared by the device list and the
 * connect-device modal so opening the modal reads the warm cache without a
 * layout jump.
 */
export const useOwnDeviceQuota = (
  scope: 'personal' | 'workspace',
  enabled = true,
  config?: SWRConfiguration,
) =>
  useClientDataSWR(
    enabled ? [OWN_DEVICE_QUOTA_KEY, scope] : null,
    () => deviceService.getOwnDeviceQuota(scope),
    config,
  );
