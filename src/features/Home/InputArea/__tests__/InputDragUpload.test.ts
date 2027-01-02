import { describe, expect, it } from 'vitest';

import { resolveInputDragOverlay } from '../InputDragUpload';

describe('resolveInputDragOverlay', () => {
  it('uses local-path copy when enableLocalPathReference is on and items are dragged', () => {
    expect(
      resolveInputDragOverlay({ dragContentKind: 'files', enableLocalPathReference: true }),
    ).toEqual({
      descKey: 'DragUpload.dragLocalPathDesc',
      iconKind: 'default',
    });

    expect(
      resolveInputDragOverlay({ dragContentKind: 'folders', enableLocalPathReference: true }),
    ).toEqual({
      descKey: 'DragUpload.dragLocalPathDesc',
      iconKind: 'folders',
    });

    expect(
      resolveInputDragOverlay({ dragContentKind: 'mixed', enableLocalPathReference: true }),
    ).toEqual({
      descKey: 'DragUpload.dragLocalPathDesc',
      iconKind: 'mixedLocalPath',
    });
  });

  it('uses folder-skip copy when enableLocalPathReference is off', () => {
    expect(
      resolveInputDragOverlay({ dragContentKind: 'files', enableLocalPathReference: false }),
    ).toEqual({
      descKey: 'DragUpload.dragFileDesc',
      iconKind: 'default',
    });

    expect(
      resolveInputDragOverlay({ dragContentKind: 'folders', enableLocalPathReference: false }),
    ).toEqual({
      descKey: 'DragUpload.dragFolderUnsupportedDesc',
      iconKind: 'folderBlocked',
    });

    expect(
      resolveInputDragOverlay({
        dragContentKind: 'folders',
        enableLocalPathReference: false,
        folderUnsupportedReason: 'remote-target',
      }),
    ).toEqual({
      descKey: 'DragUpload.dragFolderRemoteTargetDesc',
      iconKind: 'folderBlocked',
    });

    expect(
      resolveInputDragOverlay({ dragContentKind: 'mixed', enableLocalPathReference: false }),
    ).toEqual({
      descKey: 'DragUpload.dragMixedSkipFolderDesc',
      iconKind: 'default',
    });

    expect(
      resolveInputDragOverlay({
        dragContentKind: 'mixed',
        enableLocalPathReference: false,
        folderUnsupportedReason: 'remote-target',
      }),
    ).toEqual({
      descKey: 'DragUpload.dragMixedSkipFolderRemoteTargetDesc',
      iconKind: 'default',
    });
  });

  it('falls back to default file copy when dragContentKind is none', () => {
    expect(
      resolveInputDragOverlay({ dragContentKind: 'none', enableLocalPathReference: true }),
    ).toEqual({
      descKey: 'DragUpload.dragFileDesc',
      iconKind: 'default',
    });
  });
});
