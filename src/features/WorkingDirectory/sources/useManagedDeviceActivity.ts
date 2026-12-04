import { isManagedCloudDevice } from '@lobechat/types';
import { useCallback, useEffect, useRef } from 'react';

import { deviceService } from '@/services/device';
import { useDeviceList } from '@/store/device/useDeviceList';

import {
  hasRecentHumanInteraction,
  HUMAN_ACTIVITY_TOUCH_INTERVAL_MS,
  touchManagedDeviceActivity,
} from './managedDeviceActivity';

export interface UseManagedDeviceActivityOptions {
  /**
   * Keep touching every minute while the user holds unsaved remote edits and
   * interacted with the surface within the recent grace window.
   */
  holdWhileDirty?: boolean;
}

/**
 * Throttled human-presence reporter for an online managed cloud device.
 *
 * Call `reportActivity` from real user events (typing, pointer/scroll in the
 * conversation or file viewer, switching/expanding files). Does nothing for
 * ordinary connected devices, sleeping devices, or background tabs.
 */
export const useManagedDeviceActivity = (
  deviceId: string | undefined,
  options?: UseManagedDeviceActivityOptions,
) => {
  const holdWhileDirty = options?.holdWhileDirty ?? false;
  const { data: devices } = useDeviceList();
  const device = deviceId ? devices?.find((item) => item.deviceId === deviceId) : undefined;
  const deviceRef = useRef(device);
  deviceRef.current = device;

  const reportActivity = useCallback(() => {
    return touchManagedDeviceActivity(deviceRef.current, {
      recordInteraction: true,
      touchDeviceActivity: (input) => deviceService.touchDeviceActivity(input),
    });
  }, []);

  const activeDirtyHold =
    holdWhileDirty && Boolean(device && device.online && isManagedCloudDevice(device));

  // Bounded: a tick only reaches the network while the user interacted within
  // the last `DIRTY_BUFFER_ACTIVITY_GRACE_MS` and the tab is visible
  // (`touchManagedDeviceActivity` checks both), so an abandoned or hidden tab
  // stops touching the device two minutes after the last gesture.
  useEffect(() => {
    if (!activeDirtyHold) return;

    const timer = setInterval(() => {
      if (!hasRecentHumanInteraction()) return;
      touchManagedDeviceActivity(deviceRef.current, {
        recordInteraction: false,
        touchDeviceActivity: (input) => deviceService.touchDeviceActivity(input),
      });
    }, HUMAN_ACTIVITY_TOUCH_INTERVAL_MS / 2);

    return () => clearInterval(timer);
  }, [activeDirtyHold]);

  return { reportActivity };
};
