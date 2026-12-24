import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice, isWakeableManagedDevice } from '@lobechat/types';

import {
  type CurrentMachine,
  isDeviceOffline,
  splitPickerDevices,
} from '@/features/DeviceManager/devicePicker';

import type { ExecutionScope } from './executionScope';

export interface EnvironmentTargetGroups {
  cloud: DeviceListItem[];
  /** Connected machines that can be picked now, this machine first. */
  connected: DeviceListItem[];
  /** Unreachable machines, folded away by default; never the current pick. */
  offline: DeviceListItem[];
}

const isCallerOnly = (device: DeviceListItem) =>
  device.scope === 'personal' || device.visibility === 'private';

/**
 * The devices one environment row offers.
 *
 * The workspace default is what every member runs on, so a machine only the
 * caller can reach is left out of that row instead of listed as locked: the
 * "Only me" row right below it is where it can be picked.
 */
export const groupEnvironmentTargets = ({
  currentMachine,
  pickedDeviceId,
  pool,
  scope,
}: {
  currentMachine: CurrentMachine;
  pickedDeviceId?: string;
  pool: DeviceListItem[];
  scope?: ExecutionScope;
}): EnvironmentTargetGroups => {
  const reachable =
    scope === 'workspace'
      ? pool.filter((device) => !isCallerOnly(device) || device.deviceId === pickedDeviceId)
      : pool;
  const { available, offline } = splitPickerDevices(
    reachable.filter((device) => !isManagedCloudDevice(device)),
    currentMachine,
  );
  const isPicked = (device: DeviceListItem) => device.deviceId === pickedDeviceId;

  return {
    cloud: reachable.filter(isManagedCloudDevice),
    connected: [...available, ...offline.filter(isPicked)],
    offline: offline.filter((device) => !isPicked(device)),
  };
};

/**
 * Whether a directory picked in this row stays the caller's own. A shared
 * device keeps one directory per agent for everyone, so "Only me" must not
 * offer to change it.
 */
export const canPickDirectoryInRow = ({
  device,
  scope,
  usesPersonalSlot,
}: {
  device?: DeviceListItem;
  scope?: ExecutionScope;
  usesPersonalSlot: boolean;
}): boolean => scope !== 'self' || usesPersonalSlot || (!!device && isCallerOnly(device));

/** A bound device that is known to be unreachable and will not wake by itself. */
export const isTargetUnreachable = (device: DeviceListItem | undefined): boolean =>
  !!device && isDeviceOffline(device) && !isWakeableManagedDevice(device);
