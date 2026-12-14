import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';

interface ShouldShowConnectLocalHintParams {
  /** The agent's device pool (`devicePoolForAgent`), stored or confirmed. */
  devices: DeviceListItem[];
  dismissed: boolean;
  isConfirmed: boolean;
  isDesktop: boolean;
  isHetero: boolean;
  isWorkspaceAgent: boolean;
}

/**
 * Whether a blank conversation should point a web user at the desktop app so
 * an external coding agent can work on their own computer.
 *
 * Shown only for a personal heterogeneous agent on web whose confirmed pool
 * holds no machine of the user's own (cloud machines don't count): that is the
 * state a coding-plan purchase lands in. A workspace agent needs its machine
 * enrolled into the workspace pool first, so installing the app alone would
 * not add it, and the device picker's enroll hint covers that case.
 */
export const shouldShowConnectLocalHint = ({
  devices,
  dismissed,
  isConfirmed,
  isDesktop,
  isHetero,
  isWorkspaceAgent,
}: ShouldShowConnectLocalHintParams): boolean => {
  if (isDesktop || !isHetero || isWorkspaceAgent || dismissed) return false;
  if (devices.some((device) => !isManagedCloudDevice(device))) return false;
  // A stored list without the user's own machine may be stale: wait for the server.
  return isConfirmed;
};
