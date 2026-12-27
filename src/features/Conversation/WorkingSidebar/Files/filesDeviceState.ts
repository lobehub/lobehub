import {
  type ManagedDeviceWakeStateInput,
  type ManagedDeviceWakeStateKind,
  resolveManagedDeviceWakeState,
} from '@/features/WorkingDirectory/sources/managedDeviceWakeState';

export type FilesEmptyStateKind =
  ManagedDeviceWakeStateKind | 'empty' | 'no-search-results' | 'unreadable';

export type FilesFooterNoticeKind =
  | ManagedDeviceWakeStateKind
  | 'folder-truncated'
  | 'index-truncated'
  | 'partial-index'
  | 'refresh-failed';

export interface FilesDeviceContext extends ManagedDeviceWakeStateInput {
  deviceId?: string;
}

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
    const deviceState = resolveManagedDeviceWakeState({ device, deviceConfirmed, wake });
    if (deviceState) return deviceState;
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
 * per-file save error. An offline personal device only matters once a refresh
 * actually failed against it.
 */
export const resolveFilesFooterNotice = ({
  dataTruncated,
  device,
  deviceConfirmed,
  deviceId,
  folderTruncatedCount,
  hasEntries = true,
  showsPartialIndex,
  showsRefreshFailure,
  wake,
}: FilesDeviceContext & {
  dataTruncated: boolean;
  folderTruncatedCount: number;
  /** False when the tree pane is rendering an empty state instead of cached entries. */
  hasEntries?: boolean;
  showsPartialIndex: boolean;
  showsRefreshFailure: boolean;
}): FilesFooterNoticeKind | null => {
  if (!hasEntries) return null;

  if (deviceId) {
    const deviceState = resolveManagedDeviceWakeState({ device, deviceConfirmed, wake });
    if (deviceState && (deviceState !== 'device-offline' || showsRefreshFailure)) {
      return deviceState;
    }
  }

  if (showsRefreshFailure) return 'refresh-failed';
  if (showsPartialIndex) return 'partial-index';
  if (dataTruncated) return 'index-truncated';
  if (folderTruncatedCount > 0) return 'folder-truncated';
  return null;
};
