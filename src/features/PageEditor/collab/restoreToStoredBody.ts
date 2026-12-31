import type { IEditor } from '@lobehub/editor';

import { useDocumentStore } from '@/store/document';

/**
 * Puts edits kept from a room ({@link keepOfflineEdits}) into a page that went
 * on without its room, on its stored body: it saves them like any edit, under
 * the edit lock. Resolves whether there was an editor to put them in.
 */
export const restoreOfflineEditsToStoredBody = (
  documentId: string,
  editor: Pick<IEditor, 'setDocument'> | undefined,
  snapshot: Record<string, unknown>,
) => {
  if (!editor) return false;
  editor.setDocument('json', JSON.stringify(snapshot), { keepId: true });
  const { markDirty, performSave } = useDocumentStore.getState();
  markDirty(documentId);
  void performSave(documentId);
  return true;
};
