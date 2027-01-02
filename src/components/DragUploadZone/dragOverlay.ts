import type { DragContentKind, FolderUnsupportedReason } from './useLocalDragUpload';

export type DragOverlayTone = 'default' | 'localPath' | 'warning';

export type DragOverlayIconKind = 'default' | 'folderBlocked' | 'folders' | 'mixedLocalPath';

export type DragOverlayTitleKey =
  | 'DragUpload.dragFileTitle'
  | 'DragUpload.dragFolderRemoteTargetTitle'
  | 'DragUpload.dragFolderUnsupportedTitle'
  | 'DragUpload.dragFolderUploadTitle'
  | 'DragUpload.dragLocalPathTitle'
  | 'DragUpload.dragMixedSkipFolderTitle'
  | 'DragUpload.dragMixedUploadTitle'
  | 'DragUpload.dragTitle';

export type DragOverlayDescKey =
  | 'DragUpload.dragDesc'
  | 'DragUpload.dragFileDesc'
  | 'DragUpload.dragFolderRemoteTargetDesc'
  | 'DragUpload.dragFolderUnsupportedDesc'
  | 'DragUpload.dragFolderUploadDesc'
  | 'DragUpload.dragLocalPathDesc'
  | 'DragUpload.dragMixedSkipFolderDesc'
  | 'DragUpload.dragMixedSkipFolderRemoteTargetDesc'
  | 'DragUpload.dragMixedUploadDesc';

export type SkippedDirectoriesToastKey =
  | 'DragUpload.folderSkippedMixedToast'
  | 'DragUpload.folderSkippedRemoteTargetMixedToast'
  | 'DragUpload.folderSkippedRemoteTargetToast'
  | 'DragUpload.folderSkippedToast';

export interface ResolveDragOverlayOptions {
  allowFolderUpload?: boolean;
  dragContentKind: DragContentKind;
  enabledFiles?: boolean;
  enableLocalPathReference?: boolean;
  folderUnsupportedReason?: FolderUnsupportedReason;
}

export interface ResolvedDragOverlayState {
  descKey: DragOverlayDescKey;
  iconKind: DragOverlayIconKind;
  titleKey: DragOverlayTitleKey;
  tone: DragOverlayTone;
}

/**
 * Resolve overlay copy, iconography, and visual tone for a drag-and-drop surface.
 *
 * Shared between `DragUploadZone` and Home's `InputDragUpload` so neither surface
 * advertises "Reference folder" when local path references are unavailable.
 */
export const resolveDragOverlayState = ({
  allowFolderUpload = false,
  dragContentKind,
  enabledFiles = true,
  enableLocalPathReference = false,
  folderUnsupportedReason,
}: ResolveDragOverlayOptions): ResolvedDragOverlayState => {
  if (enableLocalPathReference && dragContentKind !== 'none') {
    return {
      descKey: 'DragUpload.dragLocalPathDesc',
      iconKind:
        dragContentKind === 'folders'
          ? 'folders'
          : dragContentKind === 'mixed'
            ? 'mixedLocalPath'
            : 'default',
      titleKey: 'DragUpload.dragLocalPathTitle',
      tone: 'localPath',
    };
  }

  if (dragContentKind === 'folders') {
    if (allowFolderUpload) {
      return {
        descKey: 'DragUpload.dragFolderUploadDesc',
        iconKind: 'folders',
        titleKey: 'DragUpload.dragFolderUploadTitle',
        tone: 'default',
      };
    }

    const isRemoteTarget = folderUnsupportedReason === 'remote-target';
    return {
      descKey: isRemoteTarget
        ? 'DragUpload.dragFolderRemoteTargetDesc'
        : 'DragUpload.dragFolderUnsupportedDesc',
      iconKind: 'folderBlocked',
      titleKey: isRemoteTarget
        ? 'DragUpload.dragFolderRemoteTargetTitle'
        : 'DragUpload.dragFolderUnsupportedTitle',
      tone: 'warning',
    };
  }

  if (dragContentKind === 'mixed') {
    if (allowFolderUpload) {
      return {
        descKey: 'DragUpload.dragMixedUploadDesc',
        iconKind: 'mixedLocalPath',
        titleKey: 'DragUpload.dragMixedUploadTitle',
        tone: 'default',
      };
    }

    const isRemoteTarget = folderUnsupportedReason === 'remote-target';
    return {
      descKey: isRemoteTarget
        ? 'DragUpload.dragMixedSkipFolderRemoteTargetDesc'
        : 'DragUpload.dragMixedSkipFolderDesc',
      iconKind: 'default',
      titleKey: 'DragUpload.dragMixedSkipFolderTitle',
      tone: 'default',
    };
  }

  return {
    descKey: enabledFiles ? 'DragUpload.dragFileDesc' : 'DragUpload.dragDesc',
    iconKind: 'default',
    titleKey: enabledFiles ? 'DragUpload.dragFileTitle' : 'DragUpload.dragTitle',
    tone: 'default',
  };
};

export const getSkippedDirectoriesToastKey = ({
  folderUnsupportedReason,
  hasFiles,
}: {
  folderUnsupportedReason?: FolderUnsupportedReason;
  hasFiles: boolean;
}): SkippedDirectoriesToastKey => {
  if (folderUnsupportedReason === 'remote-target') {
    return hasFiles
      ? 'DragUpload.folderSkippedRemoteTargetMixedToast'
      : 'DragUpload.folderSkippedRemoteTargetToast';
  }
  return hasFiles ? 'DragUpload.folderSkippedMixedToast' : 'DragUpload.folderSkippedToast';
};
