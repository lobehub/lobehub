'use client';

import type { DeviceScope, DeviceVisibility } from '@lobechat/types';
import { memo } from 'react';

export interface ManagedDeviceCreateEntryProps {
  /**
   * Where the device list renders the entry:
   * - `empty`: primary showcase in the empty state
   * - `banner`: showcase card in the cloud section when the user has only self-connected devices
   * - `card`: in-grid create / upgrade card alongside existing cloud devices
   * - `toolbar`: action button in the page toolbar
   */
  placement: 'banner' | 'card' | 'empty' | 'toolbar';
  /** Which device pool the list manages. */
  scope: DeviceScope;
  /** Compact control sizing forwarded from the toolbar. */
  size?: 'small';
  /** Workspace scope only: the visibility tab the list is filtered to. */
  visibility?: DeviceVisibility;
}

/**
 * An entry for creating or unlocking a managed cloud device, rendered by the
 * device list at the slot given by `placement`. The list renders it only while
 * the `managed_cloud_device` flag is on for the user.
 *
 * Nothing in the open-source build: it has no managed device provider.
 * Downstream builds override this module through their own `@/business/...`
 * mapping.
 */
const ManagedDeviceCreateEntry = memo<ManagedDeviceCreateEntryProps>(() => null);

ManagedDeviceCreateEntry.displayName = 'ManagedDeviceCreateEntry';

export default ManagedDeviceCreateEntry;
