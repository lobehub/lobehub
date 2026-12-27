import type { DeviceScope } from '@lobechat/types';

export interface ManagedDeviceCountQuota {
  count: number;
  limit: number | null;
}

/**
 * Managed cloud device count against the active scope's plan limit.
 * Open-source builds have no managed cloud devices, so this returns `undefined`.
 */
export const useManagedDeviceQuota = (
  _scope: DeviceScope,
  _enabled = true,
): ManagedDeviceCountQuota | undefined => undefined;

/** Revalidate cached managed cloud device quota & usage summary (no-op in OSS). */
export const refreshManagedDeviceQuota = async (): Promise<void> => {};
