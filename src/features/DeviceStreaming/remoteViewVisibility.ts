import type { DeviceListItem } from '@lobechat/types';

import { canHostStream } from '@/store/device';

export const isRemoteViewAvailable = ({
  currentDeviceId,
  device,
  isDesktop,
  labEnabled,
}: {
  currentDeviceId?: string;
  device?: DeviceListItem;
  isDesktop: boolean;
  labEnabled: boolean;
}): boolean =>
  isDesktop &&
  labEnabled &&
  !!device &&
  device.deviceId !== currentDeviceId &&
  canHostStream(device);
