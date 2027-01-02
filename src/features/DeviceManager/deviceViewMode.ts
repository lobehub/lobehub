import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { deviceClientKinds } from '@lobechat/utils/deviceLabel';
import { useLocalStorageState } from 'ahooks';

export type DeviceViewMode = 'card' | 'list';

export const DEVICE_VIEW_MODE_STORAGE_KEY = 'LOBE_DEVICE_VIEW_MODE';

export const normalizeDeviceViewMode = (value: unknown): DeviceViewMode =>
  value === 'list' ? 'list' : 'card';

/**
 * Persisted layout preference for the Devices page. Defaults to the 2-column
 * card grid and switches cleanly to the aligned compact list view across tabs
 * and reloads.
 */
export const useDeviceViewMode = () => {
  const [mode = 'card', setMode] = useLocalStorageState<DeviceViewMode>(
    DEVICE_VIEW_MODE_STORAGE_KEY,
    {
      defaultValue: 'card',
      listenStorageChange: true,
    },
  );

  return [normalizeDeviceViewMode(mode), setMode] as const;
};

export interface DeviceListMetaInput {
  device: Pick<
    DeviceListItem,
    | 'channels'
    | 'deviceId'
    | 'hostname'
    | 'identitySource'
    | 'scope'
    | 'sharedFromPersonal'
    | 'sharedWorkspaces'
  >;
  hasDistinctHostname: boolean;
  idFragment?: string;
  isGovernanceOnly: boolean;
  managedSpecLabel?: string;
  platformLabel?: string;
  sharedByLabel?: string;
  sharedWorkspacesLabel?: string;
}

/**
 * Builds the compact, single-line secondary metadata string for a row in list
 * view — replacing the card's heterogeneous tag pile with calm dot-separated
 * text so every row stays aligned and scannable.
 */
export const buildDeviceListMetaParts = ({
  device,
  hasDistinctHostname,
  idFragment,
  isGovernanceOnly,
  managedSpecLabel,
  platformLabel,
  sharedByLabel,
  sharedWorkspacesLabel,
}: DeviceListMetaInput): string[] => {
  if (isGovernanceOnly) return managedSpecLabel ? [managedSpecLabel] : [];

  const isManaged = isManagedCloudDevice(device);
  const parts: string[] = [];

  if (platformLabel) parts.push(platformLabel);

  const clientKinds = deviceClientKinds(device);
  if (clientKinds.length > 0) parts.push(clientKinds.join(', '));

  if (managedSpecLabel) parts.push(managedSpecLabel);

  if (!isManaged && hasDistinctHostname && device.hostname) parts.push(device.hostname);

  if (idFragment) parts.push(`#${idFragment}`);

  if (device.scope === 'workspace' && device.sharedFromPersonal && sharedByLabel) {
    parts.push(sharedByLabel);
  }

  if (
    device.scope === 'personal' &&
    device.sharedWorkspaces &&
    device.sharedWorkspaces.length > 0 &&
    sharedWorkspacesLabel
  ) {
    parts.push(sharedWorkspacesLabel);
  }

  return parts;
};
