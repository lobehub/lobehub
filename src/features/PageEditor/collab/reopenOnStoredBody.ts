import type { DocumentSizeInfo } from '@lobechat/types';

import { isValidEditorData } from '@/libs/editor/isValidEditorData';
import { documentService } from '@/services/document';
import { useDocumentStore } from '@/store/document';
import { documentDetailResource } from '@/store/document/slices/document/projection';

import { getRoomFallback, markRoomTooLarge } from './roomFallback';

const reopening = new Map<string, Promise<void>>();

const readStoredPage = async (documentId: string) => {
  try {
    return await documentService.getDocumentById(documentId);
  } catch (error) {
    console.error('[page-collab] reading the stored page after its room failed', error);
  }
};

/**
 * Takes a page out of its dropped size-blocked room onto its stored body, for
 * single-writer editing. The edits the room held unsaved are the ones the size
 * limit refused, so they go with the room: the editor is not read into the store
 * again and nothing is kept as offline edits. The stored body is read from the
 * server first and replaces the room's in the store, which the editor loads once
 * it leaves the room; the size notice shows the size the server reports for it.
 *
 * The member who asked and the ones the room told (`doc_too_large`) all come
 * here, in whichever order the answer and the message arrive: one read per page.
 */
export const reopenOnStoredBody = (documentId: string): Promise<void> => {
  if (getRoomFallback(documentId) === 'too_large') return Promise.resolve();
  const pending = reopening.get(documentId);
  if (pending) return pending;

  const run = (async () => {
    const scope = documentDetailResource.scope.get();
    const read = await readStoredPage(documentId);
    const store = useDocumentStore.getState();
    // Without an answer, the last stored row this client read: the refused
    // edits never reached it.
    const stored = read ?? store.documentDetailMap[documentId]?.document ?? undefined;
    const sameScope = scope === documentDetailResource.scope.get();

    store.discardEditorSync(documentId);
    store.cancelDebouncedSave(documentId);
    if (store.documents[documentId]) {
      const content = stored?.content ?? '';
      const editorData = isValidEditorData(stored?.editorData) ? stored.editorData : null;
      store.internal_dispatchDocument(
        {
          id: documentId,
          type: 'updateDocument',
          value: {
            collab: false,
            isDirty: false,
            saveBlockedByLock: false,
            // The room's size went with it.
            size: (read as { size?: DocumentSizeInfo } | undefined)?.size,
            sizeLimitError: undefined,
            ...(stored && sameScope
              ? {
                  content,
                  editorData,
                  lastSavedContent: content,
                  lastSavedEditorData: editorData,
                  lastUpdatedTime: new Date(stored.updatedAt),
                  loadedBody: undefined,
                  saveStatus: 'saved' as const,
                }
              : {}),
          },
        },
        'reopenOnStoredBody',
      );
      if (read && sameScope) store.internal_adoptDocumentDetail(documentId, read, scope);
    }
    markRoomTooLarge(documentId);
  })().finally(() => reopening.delete(documentId));

  reopening.set(documentId, run);
  return run;
};

/** For tests. */
export const resetReopening = () => reopening.clear();
