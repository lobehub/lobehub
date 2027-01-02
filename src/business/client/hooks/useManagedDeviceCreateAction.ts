import type { DeviceScope, DeviceVisibility } from '@lobechat/types';

export interface ManagedDeviceCreateAction {
  /** The plan stands in the way: opening leads to an upgrade instead. */
  locked: boolean;
  /** Opens the create dialog, or the upgrade when locked. */
  open: () => void;
}

/**
 * Creating a managed cloud device, as an action a menu can list: `null` when
 * this deployment offers none.
 *
 * Nothing in the open-source build: it has no managed device provider.
 * Downstream builds override this module through their own `@/business/...`
 * mapping.
 */
export const useManagedDeviceCreateAction = (_options: {
  scope: DeviceScope;
  visibility?: DeviceVisibility;
}): ManagedDeviceCreateAction | null => null;
