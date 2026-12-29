import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { documentService } from '@/services/document';
import { useDocumentStore } from '@/store/document';

import { leaveBlockedRoom } from './leaveBlockedRoom';
import { takeOfflineEdits } from './offlineEdits';
import { resetReopening } from './reopenOnStoredBody';

const { markRoomTooLarge } = vi.hoisted(() => ({ markRoomTooLarge: vi.fn() }));

vi.mock('@/services/document', () => ({
  documentService: {
    getDocumentById: vi.fn(),
    leaveBlockedRoom: vi.fn(),
    updateDocument: vi.fn(),
  },
}));
vi.mock('@/services/notebook', () => ({ notebookService: { updateDocument: vi.fn() } }));
vi.mock('./roomFallback', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  markRoomTooLarge,
}));

const bodyOf = (text: string) => ({
  root: {
    children: [{ children: [{ text, type: 'text' }], type: 'paragraph' }],
    type: 'root',
  },
});
const STORED = bodyOf('stored');
const ROOM = bodyOf('stored ROOMGROW');
const STORED_SIZE = { bodyBytes: 55_872, limit: 65_536, plan: 'free', state: 'warn' as const };

/** A page in its room: the store holds the room's body, and the editor is ahead of it. */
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
    store.markEditorChanged();
    store.setDocumentSize('doc-1', { bodyBytes: 76_150, limit: 65_536, state: 'blocked' });
  });
};

/** What the page session does once it leaves the room. */
const tearDownRoomSession = () =>
  act(() => {
    useDocumentStore.getState().setDocumentCollab('doc-1', false);
    useDocumentStore.getState().flushEditorSync('doc-1');
  });

describe('leaveBlockedRoom', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetReopening();
    vi.mocked(documentService.getDocumentById).mockResolvedValue({
      content: '# stored',
      editorData: STORED,
      id: 'doc-1',
      size: STORED_SIZE,
      updatedAt: new Date('2026-12-24T18:30:00.000Z'),
    } as any);
  });

  afterEach(() => {
    act(() => {
      useDocumentStore.getState().cancelDebouncedSave('doc-1');
      useDocumentStore.getState().closeDocument('doc-1');
    });
  });

  // The room's unsaved edits are the ones the size limit refused: the page goes
  // on single-writer with the body the server stored, not with them.
  it('loads the stored body before the page goes on alone, discarding the room body', async () => {
    vi.mocked(documentService.leaveBlockedRoom).mockResolvedValue({ dropped: true });
    openInBlockedRoom();
    let bodyAtLeave: unknown;
    markRoomTooLarge.mockImplementation(() => {
      bodyAtLeave = useDocumentStore.getState().documents['doc-1']?.editorData;
    });

    await act(async () => {
      await expect(leaveBlockedRoom('doc-1')).resolves.toEqual({ dropped: true });
    });
    tearDownRoomSession();

    expect(useDocumentStore.getState().documents['doc-1']).toMatchObject({
      collab: false,
      content: '# stored',
      editorData: STORED,
      isDirty: false,
      lastSavedContent: '# stored',
      lastSavedEditorData: STORED,
      size: STORED_SIZE,
    });
    expect(documentService.getDocumentById).toHaveBeenCalledWith('doc-1');
    expect(markRoomTooLarge).toHaveBeenCalledWith('doc-1');
    expect(bodyAtLeave).toEqual(STORED);
    expect(takeOfflineEdits('doc-1')).toBeUndefined();
    expect(documentService.updateDocument).not.toHaveBeenCalled();
  });

  // Every member's page asks once the room fills up, and asks again when the room
  // tells it it closed: one call per page.
  it('asks the server once while a leave is under way', async () => {
    let answer!: (value: { dropped: boolean }) => void;
    vi.mocked(documentService.leaveBlockedRoom).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    openInBlockedRoom();

    const first = leaveBlockedRoom('doc-1');
    const second = leaveBlockedRoom('doc-1');
    await act(async () => {
      answer({ dropped: true });
      await Promise.all([first, second]);
    });

    expect(documentService.leaveBlockedRoom).toHaveBeenCalledTimes(1);
    expect(markRoomTooLarge).toHaveBeenCalledTimes(1);
  });

  // A plan upgrade or a trim lifted the block: the room stays, writable again.
  it('stays in a room that is no longer blocked and shows its size', async () => {
    const size = { bodyBytes: 500_000, limit: 5_242_880, plan: 'plus', state: 'ok' as const };
    vi.mocked(documentService.leaveBlockedRoom).mockResolvedValue({ dropped: false, size });
    openInBlockedRoom();

    await act(async () => {
      await expect(leaveBlockedRoom('doc-1')).resolves.toEqual({ dropped: false, size });
    });

    expect(markRoomTooLarge).not.toHaveBeenCalled();
    expect(documentService.getDocumentById).not.toHaveBeenCalled();
    expect(useDocumentStore.getState().documents['doc-1']?.size).toEqual(size);
  });
});
