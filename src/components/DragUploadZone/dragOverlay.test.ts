import { describe, expect, it } from 'vitest';

import { getSkippedDirectoriesToastKey, resolveDragOverlayState } from './dragOverlay';

describe('resolveDragOverlayState', () => {
  it('uses local-path reference overlay when enableLocalPathReference is on', () => {
    expect(
      resolveDragOverlayState({
        dragContentKind: 'folders',
        enableLocalPathReference: true,
      }),
    ).toEqual({
      descKey: 'DragUpload.dragLocalPathDesc',
      iconKind: 'folders',
      titleKey: 'DragUpload.dragLocalPathTitle',
      tone: 'localPath',
    });
  });

  it('warns that folders are unavailable on remote devices when enableLocalPathReference is off', () => {
    expect(
      resolveDragOverlayState({
        dragContentKind: 'folders',
        enableLocalPathReference: false,
        folderUnsupportedReason: 'remote-target',
      }),
    ).toEqual({
      descKey: 'DragUpload.dragFolderRemoteTargetDesc',
      iconKind: 'folderBlocked',
      titleKey: 'DragUpload.dragFolderRemoteTargetTitle',
      tone: 'warning',
    });
  });

  it('warns that folders cannot be uploaded on generic chat drop zones', () => {
    expect(
      resolveDragOverlayState({
        dragContentKind: 'folders',
        enableLocalPathReference: false,
      }),
    ).toEqual({
      descKey: 'DragUpload.dragFolderUnsupportedDesc',
      iconKind: 'folderBlocked',
      titleKey: 'DragUpload.dragFolderUnsupportedTitle',
      tone: 'warning',
    });
  });

  it('explains that mixed drops upload files and skip folders when folder upload is off', () => {
    expect(
      resolveDragOverlayState({
        dragContentKind: 'mixed',
        enableLocalPathReference: false,
        folderUnsupportedReason: 'remote-target',
      }),
    ).toEqual({
      descKey: 'DragUpload.dragMixedSkipFolderRemoteTargetDesc',
      iconKind: 'default',
      titleKey: 'DragUpload.dragMixedSkipFolderTitle',
      tone: 'default',
    });
  });

  it('shows folder upload copy when allowFolderUpload is explicitly enabled', () => {
    expect(
      resolveDragOverlayState({
        allowFolderUpload: true,
        dragContentKind: 'folders',
        enableLocalPathReference: false,
      }),
    ).toEqual({
      descKey: 'DragUpload.dragFolderUploadDesc',
      iconKind: 'folders',
      titleKey: 'DragUpload.dragFolderUploadTitle',
      tone: 'default',
    });

    expect(
      resolveDragOverlayState({
        allowFolderUpload: true,
        dragContentKind: 'mixed',
        enableLocalPathReference: false,
      }),
    ).toEqual({
      descKey: 'DragUpload.dragMixedUploadDesc',
      iconKind: 'mixedLocalPath',
      titleKey: 'DragUpload.dragMixedUploadTitle',
      tone: 'default',
    });
  });
});

describe('getSkippedDirectoriesToastKey', () => {
  it('picks remote-target vs default toast keys for pure folder and mixed drops', () => {
    expect(
      getSkippedDirectoriesToastKey({ folderUnsupportedReason: 'remote-target', hasFiles: false }),
    ).toBe('DragUpload.folderSkippedRemoteTargetToast');
    expect(
      getSkippedDirectoriesToastKey({ folderUnsupportedReason: 'remote-target', hasFiles: true }),
    ).toBe('DragUpload.folderSkippedRemoteTargetMixedToast');
    expect(getSkippedDirectoriesToastKey({ hasFiles: false })).toBe(
      'DragUpload.folderSkippedToast',
    );
    expect(getSkippedDirectoriesToastKey({ hasFiles: true })).toBe(
      'DragUpload.folderSkippedMixedToast',
    );
  });
});
