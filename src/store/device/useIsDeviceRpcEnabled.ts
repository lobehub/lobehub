import { deviceSelectors } from './selectors';
import { useDeviceStore } from './store';

/**
 * Lightweight presence poll interval while remote device RPCs are paused so
 * git / skills / quota hooks recover automatically once the device reconnects,
 * even when the chat stays focused and no Overview surface is mounted.
 */
export const OFFLINE_DEVICE_PRESENCE_POLL_MS = 30_000;

/**
 * Whether remote RPCs targeting `deviceId` should run. Returns `true` for local
 * IPC (`deviceId` undefined), unknown devices, or devices with unknown presence,
 * and `false` only when the server has confirmed the device is offline.
 */
export const useIsDeviceRpcEnabled = (deviceId: string | undefined): boolean => {
  const isKnownOffline = useDeviceStore(deviceSelectors.isDeviceKnownOffline(deviceId));
  useDeviceStore((s) => s.useFetchDevices)(isKnownOffline, {
    refreshInterval: OFFLINE_DEVICE_PRESENCE_POLL_MS,
    revalidateOnMount: false,
  });
  return !isKnownOffline;
};
