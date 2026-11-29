'use client';

import type { DeviceListItem } from '@lobechat/types';
import { memo } from 'react';

export interface ManagedDeviceConnectTabProps {
  /** The managed cloud device opened in the detail page. */
  device: DeviceListItem;
}

/**
 * Whether this build provides a Connect tab on managed cloud device detail
 * pages. Downstream builds override this module through `@/business/...` and
 * set this to `true`.
 */
export const hasManagedDeviceConnectTab = false;

/**
 * Data Plane connection panel (SSH command, SSH public keys, HTTP endpoints,
 * and API keys) rendered inside the device detail page's Connect tab.
 *
 * Nothing in the open-source build: it has no managed device provider.
 */
const ManagedDeviceConnectTab = memo<ManagedDeviceConnectTabProps>(() => null);

ManagedDeviceConnectTab.displayName = 'ManagedDeviceConnectTab';

export default ManagedDeviceConnectTab;
