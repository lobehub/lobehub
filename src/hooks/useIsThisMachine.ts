import { useLocalMachineDeviceIds } from './useLocalMachineDeviceIds';

/**
 * Whether a device is the machine this desktop app runs on, by any id it holds:
 * a workspace lists it under another id than its personal one. False off-desktop.
 */
export const useIsThisMachine = (deviceId?: string): boolean => {
  const localMachineIds = useLocalMachineDeviceIds();

  return !!deviceId && localMachineIds.includes(deviceId);
};
