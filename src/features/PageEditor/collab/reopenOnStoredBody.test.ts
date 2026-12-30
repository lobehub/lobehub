import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { documentService } from '@/services/document';
import { useDocumentStore } from '@/store/document';

import { reopenOnStoredBody, resetReopening } from './reopenOnStoredBody';
import { markRoomTooLarge, resetRoomFallbacks } from './roomFallback';

vi.mock('@/services/document', () => ({
  documentService: { getDocumentById: vi.fn(), updateDocument: vi.fn() },
}));
vi.mock('@/services/notebook', () => ({ notebookService: { updateDocument: vi.fn() } }));

const bodyOf = (text: string) => ({
  root: {
    children: [{ children: [{ text, type: 'text' }], type: 'paragraph' }],
    type: 'root',
  },
});
const STORED = bodyOf('stored');
const ROOM = bodyOf('stored ROOMGROW');
const storedRow = (size?: unknown) =>
  ({
    content: '# stored',
    editorData: STORED,
    id: 'doc-1',
    size,
    updatedAt: new Date('2026-12-24T18:30:00.000Z'),
  }) as any;

const openInBlockedRoom = () => {
  const editor = {
    getDocument: vi.fn((type: string) => (type === 'json' ? ROOM : '# stored ROOMGROW')),
    setDocument: vi.fn(),
  };
  act(() => {
    const store = useDocumentStore.getState();
    store.initDocumentWithEditor({
      content: '# stored',
      documentId: 'doc-1',
      editor: editor as any,
      editorData: STORED,
      sourceType: 'page',
      updatedAt: new Date('2026-12-24T18:00:00.000Z'),
    });
    store.setDocumentCollab('doc-1', true);
    store.handleContentChange();
    store.setDocumentSize('doc-1', { bodyBytes: 76_150, limit: 65_536, state: 'blocked' });
  });
};

const page = () => useDocumentStore.getState().documents['doc-1'];

describe('reopenOnStoredBody', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetReopening();
    resetRoomFallbacks();
  });

  afterEach(() => {
    act(() => {
      useDocumentStore.getState().cancelDebouncedSave('doc-1');
      useDocumentStore.getState().closeDocument('doc-1');
    });
  });

  // The member who clicked gets the answer and the room's `doc_too_large`; the
  // page must not depend on which lands first.
  it('reads the stored page once when the answer and the room message both arrive', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(storedRow());
    openInBlockedRoom();

    await act(async () => {
      await Promise.all([reopenOnStoredBody('doc-1'), reopenOnStoredBody('doc-1')]);
    });

    expect(documentService.getDocumentById).toHaveBeenCalledTimes(1);
    expect(page()).toMatchObject({ collab: false, editorData: STORED, isDirty: false });
  });

  // Already alone on the stored body (and maybe editing it): a late message changes nothing.
  it('leaves a page that already went on alone as it is', async () => {
    openInBlockedRoom();
    markRoomTooLarge('doc-1');

    await act(async () => {
      await reopenOnStoredBody('doc-1');
    });

    expect(documentService.getDocumentById).not.toHaveBeenCalled();
  });

  // The refused edits never reached the stored row this client last read.
  it('falls back to the last stored row read when the server cannot be reached', async () => {
    vi.mocked(documentService.getDocumentById).mockRejectedValue(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    openInBlockedRoom();
    act(() => useDocumentStore.getState().internal_adoptDocumentDetail('doc-1', storedRow()));

    await act(async () => {
      await reopenOnStoredBody('doc-1');
    });

    expect(page()).toMatchObject({
      collab: false,
      editorData: STORED,
      lastSavedEditorData: STORED,
    });
    // No size the server reported for the stored body: the room's is not shown.
    expect(page()?.size).toBeUndefined();
  });
});
