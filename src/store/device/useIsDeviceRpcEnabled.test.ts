import type { DeviceListItem } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEVICE_LIST_KEY } from './projection';
import { useDeviceStore } from './store';
import { OFFLINE_DEVICE_PRESENCE_POLL_MS, useIsDeviceRpcEnabled } from './useIsDeviceRpcEnabled';

const makeDevice = (overrides: Partial<DeviceListItem> = {}): DeviceListItem =>
  ({
    channels: [],
    deviceId: 'dev-1',
    lastSeen: '',
    online: true,
    onlineUnknown: false,
    ...overrides,
  }) as unknown as DeviceListItem;

describe('useIsDeviceRpcEnabled', () => {
  const originalUseFetchDevices = useDeviceStore.getState().useFetchDevices;

  afterEach(() => {
    act(() => {
      useDeviceStore.setState({
        deviceListMap: {},
        useFetchDevices: originalUseFetchDevices,
      });
    });
  });

  it('activates presence polling only while the device is confirmed offline', () => {
    const useFetchDevicesSpy = vi.fn().mockReturnValue({
      error: undefined,
      isHydrated: true,
      isValidating: false,
      revalidate: vi.fn(),
    });

    act(() => {
      useDeviceStore.setState({
        deviceListMap: { [DEVICE_LIST_KEY]: [makeDevice({ online: false })] },
        useFetchDevices: useFetchDevicesSpy,
      });
    });

    const { result, unmount } = renderHook(() => useIsDeviceRpcEnabled('dev-1'));
    expect(result.current).toBe(false);
    expect(useFetchDevicesSpy).toHaveBeenLastCalledWith(true, {
      refreshInterval: OFFLINE_DEVICE_PRESENCE_POLL_MS,
      revalidateOnMount: false,
    });

    // Once presence flips back online, RPCs resume and offline polling stops.
    act(() => {
      useDeviceStore.setState({
        deviceListMap: { [DEVICE_LIST_KEY]: [makeDevice({ online: true })] },
      });
    });

    expect(result.current).toBe(true);
    expect(useFetchDevicesSpy).toHaveBeenLastCalledWith(false, {
      refreshInterval: OFFLINE_DEVICE_PRESENCE_POLL_MS,
      revalidateOnMount: false,
    });

    unmount();
  });
});
