import type { IEditor } from '@lobehub/editor';

import { loroServiceOf } from './loroService';

const snapshots = new Map<string, Record<string, unknown>>();

/**
 * Keeps what this member typed and the room never acked when the page starts over
 * from its room (a new epoch: the room re-seeded from the stored page).
 */
export const keepOfflineEdits = (
  documentId: string,
  editor: Pick<IEditor, 'getDocument'> | undefined,
  pendingCount: number,
) => {
  if (pendingCount === 0 || !editor) return;
  const snapshot = editor.getDocument('json') as unknown as Record<string, unknown> | undefined;
  if (snapshot) snapshots.set(documentId, snapshot);
};

/** The kept edits, once: the page offers them on its next sync. */
export const takeOfflineEdits = (documentId: string) => {
  const snapshot = snapshots.get(documentId);
  snapshots.delete(documentId);
  return snapshot;
};

/**
 * Reconciles the kept page into the room the editor is bound to: only the blocks
 * that differ become Loro ops. Resolves whether the page changed.
 */
export const restoreOfflineEdits = (
  editor: Pick<IEditor, 'requireService'> | undefined,
  snapshot: Record<string, unknown>,
) => loroServiceOf(editor as IEditor | undefined)?.applyExternalEditorData(snapshot) ?? false;
