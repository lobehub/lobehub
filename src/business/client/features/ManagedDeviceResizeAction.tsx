'use client';

import type { DeviceListItem } from '@lobechat/types';
import { memo } from 'react';

export interface ManagedDeviceResizeActionProps {
  /** The managed cloud device opened in the detail page. */
  device: DeviceListItem;
}

/**
 * Resize action rendered in the managed cloud device detail header.
 *
 * Nothing in the open-source build: it has no managed device provider.
 * Downstream builds override this module through `@/business/...`.
 */
const ManagedDeviceResizeAction = memo<ManagedDeviceResizeActionProps>(() => null);

ManagedDeviceResizeAction.displayName = 'ManagedDeviceResizeAction';

export default ManagedDeviceResizeAction;
