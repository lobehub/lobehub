import { isManagedCloudDevice } from '@lobechat/types';

import type { ManagedDeviceWakeRefusal } from '@/features/ChatInput/ControlBar/reconnectDevice';
import type { DeviceWakeStatus } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';

export type FilesEmptyStateKind =
  | 'cloud-sleeping'
  | 'cloud-wake-failed'
  | 'cloud-wake-refused-funds'
  | 'cloud-wake-refused-quota'
  | 'cloud-wake-slow'
  | 'cloud-waking'
  | 'device-offline'
  | 'empty'
  | 'no-search-results'
  | 'unreadable';

export type FilesFooterNoticeKind =
  | 'cloud-sleeping'
  | 'cloud-wake-failed'
  | 'cloud-wake-refused-funds'
  | 'cloud-wake-refused-quota'
  | 'cloud-wake-slow'
  | 'cloud-waking'
  | 'device-offline'
  | 'folder-truncated'
  | 'index-truncated'
  | 'partial-index'
  | 'refresh-failed';

export interface FilesDeviceContext {
  device?: {
    identitySource?: string | null;
    online: boolean;
  };
  deviceConfirmed: boolean;
  deviceId?: string;
  wake: {
    refusal?: ManagedDeviceWakeRefusal;
    sleeping?: boolean;
    status: DeviceWakeStatus;
  };
}

const resolveWakeFailureKind = (
  refusal?: ManagedDeviceWakeRefusal,
): 'cloud-wake-failed' | 'cloud-wake-refused-funds' | 'cloud-wake-refused-quota' => {
  if (refusal === 'funds') return 'cloud-wake-refused-funds';
  if (refusal === 'quota') return 'cloud-wake-refused-quota';
  return 'cloud-wake-failed';
};

/**
 * Empty-state reason when the Files tree has zero entries to render.
 */
export const resolveFilesEmptyState = ({
  device,
  deviceConfirmed,
  deviceId,
  hasDisplayFilter,
  hasError,
  wake,
}: FilesDeviceContext & {
  hasDisplayFilter: boolean;
  hasError: boolean;
}): FilesEmptyStateKind => {
  if (deviceId) {
    if (wake.status === 'waking') return 'cloud-waking';
    if (wake.sleeping) return 'cloud-sleeping';
    if (wake.status === 'starting') return 'cloud-wake-slow';
    if (wake.status === 'failed') return resolveWakeFailureKind(wake.refusal);
    if (deviceConfirmed && device && !device.online && !isManagedCloudDevice(device)) {
      return 'device-offline';
    }
  }

  if (hasError) return 'unreadable';
  if (hasDisplayFilter) return 'no-search-results';
  return 'empty';
};

/**
 * Footer status bar kind when a cached file tree is shown on screen.
 *
 * Cloud-machine sleep/wake states outrank generic refresh failure so a
 * suspended cloud machine never masquerades as a broken directory read or a
 * per-file save error.
 */
export const resolveFilesFooterNotice = ({
  dataTruncated,
  device,
  deviceConfirmed,
  deviceId,
  folderTruncatedCount,
  showsPartialIndex,
  showsRefreshFailure,
  wake,
}: FilesDeviceContext & {
  dataTruncated: boolean;
  folderTruncatedCount: number;
  showsPartialIndex: boolean;
  showsRefreshFailure: boolean;
}): FilesFooterNoticeKind | null => {
  if (deviceId) {
    if (wake.status === 'waking') return 'cloud-waking';
    if (wake.sleeping) return 'cloud-sleeping';
    if (wake.status === 'starting') return 'cloud-wake-slow';
    if (wake.status === 'failed') return resolveWakeFailureKind(wake.refusal);
    if (
      showsRefreshFailure &&
      deviceConfirmed &&
      device &&
      !device.online &&
      !isManagedCloudDevice(device)
    ) {
      return 'device-offline';
    }
  }

  if (showsRefreshFailure) return 'refresh-failed';
  if (showsPartialIndex) return 'partial-index';
  if (dataTruncated) return 'index-truncated';
  if (folderTruncatedCount > 0) return 'folder-truncated';
  return null;
};
