'use client';

import type { DeviceScope } from '@lobechat/types';
import { memo } from 'react';

export interface ManagedDeviceMemberUsageProps {
  /** Incremented by the host toolbar when the user refreshes the device list. */
  refreshKey?: number;
  /** Personal or workspace device pool. */
  scope: DeviceScope;
}

/**
 * Member cloud device usage and budget control panel rendered on the devices
 * settings page.
 *
 * Nothing in the open-source build: it has no managed device provider.
 * Downstream builds override this module through `@/business/...`.
 */
const ManagedDeviceMemberUsage = memo<ManagedDeviceMemberUsageProps>(() => null);

ManagedDeviceMemberUsage.displayName = 'ManagedDeviceMemberUsage';

export default ManagedDeviceMemberUsage;
