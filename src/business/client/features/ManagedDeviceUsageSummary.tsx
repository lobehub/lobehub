'use client';

import type { DeviceScope } from '@lobechat/types';
import { memo } from 'react';

export interface ManagedDeviceUsageSummaryProps {
  /** Incremented by the host toolbar when the user refreshes the device list. */
  refreshKey?: number;
  /** Personal or workspace device pool whose usage is summarized. */
  scope: DeviceScope;
}

/**
 * Resource usage summary bar rendered above the managed cloud device grid.
 *
 * Nothing in the open-source build: it has no managed device provider.
 * Downstream builds override this module through `@/business/...`.
 */
const ManagedDeviceUsageSummary = memo<ManagedDeviceUsageSummaryProps>(() => null);

ManagedDeviceUsageSummary.displayName = 'ManagedDeviceUsageSummary';

export default ManagedDeviceUsageSummary;
