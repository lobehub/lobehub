'use client';

import type { DeviceScope, DeviceVisibility } from '@lobechat/types';
import { memo } from 'react';

export type ManagedDeviceCreateSurface = 'agent_env' | 'chat_switcher' | 'device_list';

export interface ManagedDeviceCreateEntryProps {
  /** Initial display name when creating from a named context (such as an agent). */
  defaultName?: string;
  /** Runs right before opening the create or unlock flow (for example, closing a host menu). */
  onBeforeOpen?: () => void;
  /** Called once a device is created, for callers that immediately bind it. */
  onCreated?: (device: { deviceId: string; friendlyName: string | null }) => void;
  /**
   * Where the surface renders the entry:
   * - `empty`: primary showcase in the empty state
   * - `banner`: showcase after a list of self-connected devices
   * - `card`: create / upgrade card after the devices when the list includes a cloud device
   * - `menu`: compact card inside an execution-target picker menu
   * - `toolbar`: action button in a toolbar
   */
  placement: 'banner' | 'card' | 'empty' | 'menu' | 'toolbar';
  /** Which device pool the surface manages. */
  scope: DeviceScope;
  /** Compact control sizing forwarded from the toolbar. */
  size?: 'small';
  /** Which surface mounts this entry. */
  surface?: ManagedDeviceCreateSurface;
  /** Workspace scope only: the visibility pool the created device joins. */
  visibility?: DeviceVisibility;
}

/**
 * An entry for creating or unlocking a managed cloud device, rendered at the
 * slot given by `placement` while the `managed_cloud_device` flag is on.
 *
 * Nothing in the open-source build: it has no managed device provider.
 * Downstream builds override this module through their own `@/business/...`
 * mapping.
 */
const ManagedDeviceCreateEntry = memo<ManagedDeviceCreateEntryProps>(() => null);

ManagedDeviceCreateEntry.displayName = 'ManagedDeviceCreateEntry';

export default ManagedDeviceCreateEntry;
