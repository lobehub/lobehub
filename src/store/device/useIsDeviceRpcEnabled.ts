import { deviceSelectors } from './selectors';
import { useDeviceStore } from './store';

/**
 * Whether remote RPCs targeting `deviceId` should run. Returns `true` for local
 * IPC (`deviceId` undefined), unknown devices, or devices with unknown presence,
 * and `false` only when the server has confirmed the device is offline.
 */
export const useIsDeviceRpcEnabled = (deviceId: string | undefined): boolean =>
  !useDeviceStore(deviceSelectors.isDeviceKnownOffline(deviceId));
