import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setDesktopWindowHidden } from '@/utils/client/pageVisibility';

import {
  DIRTY_BUFFER_ACTIVITY_GRACE_MS,
  hasRecentHumanInteraction,
  HUMAN_ACTIVITY_TOUCH_INTERVAL_MS,
  resetManagedDeviceActivityState,
  touchManagedDeviceActivity,
} from './managedDeviceActivity';

const onlineCloudDevice = {
  deviceId: 'cloud-1',
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  online: true,
  scope: 'workspace' as const,
};

describe('managedDeviceActivity', () => {
  beforeEach(() => {
    resetManagedDeviceActivityState();
    setDesktopWindowHidden(false);
  });

  it('throttles human interaction touches to once per interval for the same cloud machine', () => {
    let now = 100_000;
    const touchDeviceActivity = vi.fn().mockResolvedValue({ active: true, success: true });
    const deps = {
      isDocumentVisible: () => true,
      now: () => now,
      touchDeviceActivity,
    };

    expect(touchManagedDeviceActivity(onlineCloudDevice, deps)).toBe(true);
    expect(touchDeviceActivity).toHaveBeenCalledTimes(1);
    expect(touchDeviceActivity).toHaveBeenCalledWith({
      deviceId: 'cloud-1',
      scope: 'workspace',
    });

    now += HUMAN_ACTIVITY_TOUCH_INTERVAL_MS - 1;
    expect(touchManagedDeviceActivity(onlineCloudDevice, deps)).toBe(false);
    expect(touchDeviceActivity).toHaveBeenCalledTimes(1);

    now += 1;
    expect(touchManagedDeviceActivity(onlineCloudDevice, deps)).toBe(true);
    expect(touchDeviceActivity).toHaveBeenCalledTimes(2);
  });

  it('skips offline devices, personal non-cloud devices, and hidden tabs', () => {
    const touchDeviceActivity = vi.fn().mockResolvedValue({ active: true, success: true });

    expect(
      touchManagedDeviceActivity(
        { ...onlineCloudDevice, online: false },
        { isDocumentVisible: () => true, touchDeviceActivity },
      ),
    ).toBe(false);

    expect(
      touchManagedDeviceActivity(
        { ...onlineCloudDevice, identitySource: 'machine-id' },
        { isDocumentVisible: () => true, touchDeviceActivity },
      ),
    ).toBe(false);

    expect(
      touchManagedDeviceActivity(onlineCloudDevice, {
        isDocumentVisible: () => false,
        touchDeviceActivity,
      }),
    ).toBe(false);

    setDesktopWindowHidden(true);
    expect(touchManagedDeviceActivity(onlineCloudDevice, { touchDeviceActivity })).toBe(false);
    setDesktopWindowHidden(false);

    expect(touchDeviceActivity).not.toHaveBeenCalled();
  });

  it('does not refresh human interaction grace window on background dirty-buffer ticks', () => {
    let now = 200_000;
    const touchDeviceActivity = vi.fn().mockResolvedValue({ active: true, success: true });

    // Real user gesture at t = 200_000
    expect(
      touchManagedDeviceActivity(onlineCloudDevice, {
        isDocumentVisible: () => true,
        now: () => now,
        touchDeviceActivity,
      }),
    ).toBe(true);

    // Background dirty-buffer tick 60s later sends keepalive RPC without renewing human timestamp
    now += HUMAN_ACTIVITY_TOUCH_INTERVAL_MS;
    expect(
      touchManagedDeviceActivity(onlineCloudDevice, {
        isDocumentVisible: () => true,
        now: () => now,
        recordInteraction: false,
        touchDeviceActivity,
      }),
    ).toBe(true);
    expect(touchDeviceActivity).toHaveBeenCalledTimes(2);

    // Grace window still expires 2 minutes after the original gesture (t = 200_000 + 120_000)
    const originalGestureAt = 200_000;
    expect(hasRecentHumanInteraction(originalGestureAt + DIRTY_BUFFER_ACTIVITY_GRACE_MS)).toBe(
      true,
    );
    expect(hasRecentHumanInteraction(originalGestureAt + DIRTY_BUFFER_ACTIVITY_GRACE_MS + 1)).toBe(
      false,
    );
  });

  it('keeps the 60s throttle on transient errors and suppresses FORBIDDEN devices for the session', async () => {
    let now = 300_000;
    const touchDeviceActivity = vi
      .fn()
      .mockRejectedValueOnce(new Error('network blip'))
      .mockRejectedValueOnce(Object.assign(new Error('FORBIDDEN'), { data: { code: 'FORBIDDEN' } }))
      .mockResolvedValue({ active: true, success: true });
    const deps = {
      isDocumentVisible: () => true,
      now: () => now,
      touchDeviceActivity,
    };

    expect(touchManagedDeviceActivity(onlineCloudDevice, deps)).toBe(true);
    await Promise.resolve();

    // Transient failure does not shorten the 60s throttle window
    now += 15_000;
    expect(touchManagedDeviceActivity(onlineCloudDevice, deps)).toBe(false);

    // Next window dispatches and hits FORBIDDEN -> device is suppressed thereafter
    now = 300_000 + HUMAN_ACTIVITY_TOUCH_INTERVAL_MS;
    expect(touchManagedDeviceActivity(onlineCloudDevice, deps)).toBe(true);
    await Promise.resolve();

    now += HUMAN_ACTIVITY_TOUCH_INTERVAL_MS;
    expect(touchManagedDeviceActivity(onlineCloudDevice, deps)).toBe(false);
    expect(touchDeviceActivity).toHaveBeenCalledTimes(2);
  });
});
