import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cacheScope } from '@/libs/replica';
import { documentService } from '@/services/document';

import { useDocumentStore } from '../../store';
import { documentDetailResource } from '../document/projection';

// Mock services
vi.mock('@/services/document', () => ({
  documentService: {
    acquireDocumentLock: vi.fn().mockResolvedValue({ holderId: null, lockedByOther: false }),
    releaseDocumentLock: vi.fn().mockResolvedValue(undefined),
    getDocumentById: vi.fn().mockResolvedValue({
      content: '# Test',
      id: 'doc-1',
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    }),
    updateDocument: vi.fn().mockResolvedValue({
      historyAppended: false,
      id: 'doc-1',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
  },
}));

vi.mock('@/services/notebook', () => ({
  notebookService: {
    updateDocument: vi.fn().mockResolvedValue({}),
  },
}));

// Create mock editor
const createValidMockEditor = () => ({
  getDocument: vi.fn((type: string) => {
    if (type === 'markdown') return '# Test';
    if (type === 'json') {
      return { root: { children: [{ children: [], type: 'paragraph' }], type: 'root' } };
    }
    return null;
  }),
  setDocument: vi.fn(),
});

describe('DocumentStore - Editor Actions (reconcile)', () => {
  beforeEach(() => {
    vi.mocked(documentService.updateDocument).mockReset().mockResolvedValue({
      historyAppended: false,
      id: 'doc-1',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    vi.mocked(documentService.acquireDocumentLock)
      .mockReset()
      .mockResolvedValue({ holderId: null, lockedByOther: false } as any);
    vi.mocked(documentService.getDocumentById)
      .mockReset()
      .mockResolvedValue({
        content: '# Test',
        id: 'doc-1',
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as any);
    vi.mocked(documentService.releaseDocumentLock)
      .mockReset()
      .mockResolvedValue(undefined as any);

    // Reset store state before each test
    const { result } = renderHook(() => useDocumentStore());
    act(() => {
      // Clear all documents and reset editor
      const state = result.current;
      Object.keys(state.documents).forEach((id) => {
        state.closeDocument(id);
      });
      state.setEditorState(undefined);
    });
    // Reset editor separately (store internal state)
    useDocumentStore.setState({ editor: undefined });
  });

  // Several cases here switch to fake timers. Restoring them here keeps one
  // failing case from leaving a frozen clock behind, which turns every later
  // `waitFor` in this file into a timeout.
  //
  // Cancel every debounced autosave first, while the case's clock is still
  // installed. The store is a singleton and `beforeEach` only cleans documents
  // still in `documents`: a save that settles after `closeDocument` re-arms an
  // autosave for the closed document, and that debounce instance survives into
  // the next case. Once the fake clock that held its timer is torn down, the
  // timer never fires, and a lodash-compatible debounce (es-toolkit >= 1.54)
  // keeps waiting on it instead of rescheduling, so the next case's autosave
  // never runs.
  afterEach(() => {
    const { cancelDebouncedSave } = useDocumentStore.getState();
    for (const id of ['doc-1', 'doc-2']) cancelDebouncedSave(id);
    vi.useRealTimers();
  });

  describe('reconcileRemote', () => {
    const baseEditorData = {
      root: { children: [{ children: [], type: 'paragraph' }], type: 'root' },
    };
    const initDirtyDoc = (result: { current: ReturnType<typeof useDocumentStore.getState> }) => {
      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Old',
          documentId: 'doc-1',
          editor: createValidMockEditor() as any,
          editorData: baseEditorData,
          sourceType: 'page',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
        result.current.markDirty('doc-1');
        result.current.triggerDebouncedSave('doc-1');
      });
      vi.mocked(documentService.updateDocument).mockClear();
    };

    it('is a no-op when the row version matches the known version', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useDocumentStore());
      initDirtyDoc(result);

      let outcome: string | undefined;
      act(() => {
        outcome = result.current.reconcileRemote('doc-1', {
          content: '# Something else',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
      });

      expect(outcome).toBe('unchanged');
      expect(result.current.documents['doc-1']).toMatchObject({ content: '# Old', isDirty: true });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(documentService.updateDocument).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it('rebases the version and keeps the draft + pending autosave when only metadata moved', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useDocumentStore());
      initDirtyDoc(result);

      let outcome: string | undefined;
      act(() => {
        outcome = result.current.reconcileRemote('doc-1', {
          content: '# Old',
          editorData: structuredClone(baseEditorData),
          updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        });
      });

      expect(outcome).toBe('rebased');
      expect(result.current.documents['doc-1']).toMatchObject({
        content: '# Old',
        isDirty: true,
        lastUpdatedTime: new Date('2026-01-02T00:00:00.000Z'),
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(documentService.updateDocument).toHaveBeenCalledTimes(1);
      expect(documentService.updateDocument).toHaveBeenCalledWith(
        expect.objectContaining({ expectedUpdatedAt: new Date('2026-01-02T00:00:00.000Z') }),
      );
      vi.useRealTimers();
    });

    it('keeps adopted SKILL.md frontmatter in the next body save', async () => {
      const editor = createValidMockEditor();
      const store = useDocumentStore.getState();
      store.initDocumentWithEditor({
        content: '---\nname: test\ndescription: old\n---\n\n# Body',
        contentFormat: 'skillMarkdown',
        documentId: 'doc-1',
        editor: editor as any,
        editorData: baseEditorData,
        sourceType: 'page',
        updatedAt: new Date('2026-01-01'),
      });
      store.reconcileRemote('doc-1', {
        content: '---\nname: test\ndescription: remote\n---\n\n# Body',
        editorData: baseEditorData,
        updatedAt: new Date('2026-01-02'),
      });
      await store.performSave('doc-1');
      expect(documentService.updateDocument).toHaveBeenLastCalledWith(
        expect.objectContaining({
          content: '---\nname: test\ndescription: remote\n---\n\n# Test',
        }),
      );
    });

    it('drops malformed remote editorData instead of adopting it', () => {
      const { result } = renderHook(() => useDocumentStore());
      initDirtyDoc(result);

      act(() => {
        result.current.reconcileRemote('doc-1', {
          content: '# Agent write',
          editorData: { root: { children: [], type: 'root' } },
          updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        });
      });

      expect(result.current.documents['doc-1']).toMatchObject({
        content: '# Agent write',
        editorData: null,
        lastSavedEditorData: null,
      });
    });

    it('treats null and undefined editorData as the same body', () => {
      const { result } = renderHook(() => useDocumentStore());
      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Old',
          documentId: 'doc-1',
          editor: createValidMockEditor() as any,
          sourceType: 'page',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
      });

      let outcome: string | undefined;
      act(() => {
        outcome = result.current.reconcileRemote('doc-1', {
          content: '# Old',
          editorData: null,
          updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        });
      });

      expect(outcome).toBe('rebased');
    });

    it('adopts the remote body, clears dirty and cancels the pending autosave', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useDocumentStore());
      initDirtyDoc(result);
      const remoteEditorData = {
        root: { children: [{ children: [{ text: 'Agent' }], type: 'paragraph' }], type: 'root' },
      };

      let outcome: string | undefined;
      act(() => {
        outcome = result.current.reconcileRemote('doc-1', {
          content: '# Agent write',
          editorData: remoteEditorData,
          updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });

      expect(outcome).toBe('adopted');
      expect(documentService.updateDocument).not.toHaveBeenCalled();
      expect(result.current.documents['doc-1']).toMatchObject({
        content: '# Agent write',
        editorData: remoteEditorData,
        isDirty: false,
        lastSavedContent: '# Agent write',
        lastSavedEditorData: remoteEditorData,
        lastUpdatedTime: new Date('2026-01-02T00:00:00.000Z'),
        saveBlockedByLock: false,
        saveStatus: 'saved',
      });
      vi.useRealTimers();
    });

    // Another member saved the page: its size notice follows what the server
    // measured for that body, not what this client last saved or was told.
    describe('size', () => {
      const stale = { bodyBytes: 76_150, limit: 65_536, state: 'blocked' as const };
      const fresh = { bodyBytes: 41_157, limit: 65_536, plan: 'free', state: 'ok' as const };
      const initWithSize = (result: { current: ReturnType<typeof useDocumentStore.getState> }) =>
        act(() => {
          result.current.initDocumentWithEditor({
            content: '# Old',
            documentId: 'doc-1',
            editor: createValidMockEditor() as any,
            editorData: baseEditorData,
            sourceType: 'page',
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
          });
          result.current.setDocumentSize('doc-1', stale);
        });

      it('takes the size the server reports with a remote body it adopts', () => {
        const { result } = renderHook(() => useDocumentStore());
        initWithSize(result);

        act(() => {
          result.current.reconcileRemote('doc-1', {
            content: '# Shrunk',
            editorData: { root: { children: [], type: 'root' } },
            size: fresh,
            updatedAt: new Date('2026-01-02T00:00:00.000Z'),
          });
        });

        expect(result.current.documents['doc-1']?.size).toEqual(fresh);
      });

      it('takes the size of a newer row whose body it already holds', () => {
        const { result } = renderHook(() => useDocumentStore());
        initWithSize(result);

        act(() => {
          result.current.reconcileRemote('doc-1', {
            content: '# Old',
            editorData: structuredClone(baseEditorData),
            size: fresh,
            updatedAt: new Date('2026-01-02T00:00:00.000Z'),
          });
        });

        expect(result.current.documents['doc-1']?.size).toEqual(fresh);
      });

      // The room reports its own page's size; its projected row can lag behind it.
      it('keeps the size a room reported for a room page', () => {
        const { result } = renderHook(() => useDocumentStore());
        initWithSize(result);
        act(() => result.current.setDocumentCollab('doc-1', true));

        act(() => {
          result.current.reconcileRemote('doc-1', {
            content: '# Old',
            size: fresh,
            updatedAt: new Date('2026-01-02T00:00:00.000Z'),
          });
        });

        expect(result.current.documents['doc-1']?.size).toEqual(stale);
      });
    });
  });

  describe('performSave versioning', () => {
    it('sends the last known updatedAt as expectedUpdatedAt', async () => {
      const { result } = renderHook(() => useDocumentStore());
      const updatedAt = new Date('2026-01-01T00:00:00.000Z');

      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Test',
          documentId: 'doc-1',
          editor: createValidMockEditor() as any,
          sourceType: 'page',
          updatedAt,
        });
        result.current.markDirty('doc-1');
      });

      await act(async () => {
        await result.current.performSave('doc-1');
      });

      expect(documentService.updateDocument).toHaveBeenCalledWith(
        expect.objectContaining({ expectedUpdatedAt: updatedAt, id: 'doc-1' }),
      );
    });

    it('omits expectedUpdatedAt when no version is known and adopts the server version', async () => {
      const { result } = renderHook(() => useDocumentStore());
      vi.mocked(documentService.updateDocument).mockResolvedValueOnce({
        historyAppended: false,
        id: 'doc-1',
        updatedAt: '2026-03-03T00:00:00.000Z',
      });

      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Test',
          documentId: 'doc-1',
          editor: createValidMockEditor() as any,
          sourceType: 'page',
        });
        result.current.markDirty('doc-1');
      });
      expect(result.current.documents['doc-1'].lastUpdatedTime).toBeNull();

      await act(async () => {
        await result.current.performSave('doc-1');
      });

      const params = vi.mocked(documentService.updateDocument).mock.calls[0][0];
      expect('expectedUpdatedAt' in params).toBe(false);
      expect(result.current.documents['doc-1'].lastUpdatedTime).toEqual(
        new Date('2026-03-03T00:00:00.000Z'),
      );
    });

    it('does not roll the store back when the save result is older than the current version', async () => {
      const { result } = renderHook(() => useDocumentStore());
      const remoteEditorData = {
        root: { children: [{ children: [{ text: 'Agent' }], type: 'paragraph' }], type: 'root' },
      };

      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Test',
          documentId: 'doc-1',
          editor: createValidMockEditor() as any,
          sourceType: 'page',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
        result.current.markDirty('doc-1');
      });

      vi.mocked(documentService.updateDocument).mockImplementationOnce(async () => {
        useDocumentStore.getState().reconcileRemote('doc-1', {
          content: '# Agent write',
          editorData: remoteEditorData,
          updatedAt: new Date('2026-01-03T00:00:00.000Z'),
        });
        return { historyAppended: false, id: 'doc-1', updatedAt: '2026-01-02T00:00:00.000Z' };
      });

      await act(async () => {
        await result.current.performSave('doc-1');
      });

      expect(result.current.documents['doc-1']).toMatchObject({
        content: '# Agent write',
        isDirty: false,
        lastSavedContent: '# Agent write',
        lastUpdatedTime: new Date('2026-01-03T00:00:00.000Z'),
        saveStatus: 'saved',
      });
    });
  });
  describe('reconcileRemote ordering', () => {
    it('ignores a row older than the version the store already holds', () => {
      const { result } = renderHook(() => useDocumentStore());
      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Saved',
          documentId: 'doc-1',
          editor: createValidMockEditor() as any,
          sourceType: 'page',
          updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        });
      });

      let outcome: string | undefined;
      act(() => {
        outcome = result.current.reconcileRemote('doc-1', {
          content: '# Stale cache',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
      });

      expect(outcome).toBe('unchanged');
      expect(result.current.documents['doc-1']).toMatchObject({
        content: '# Saved',
        lastUpdatedTime: new Date('2026-01-02T00:00:00.000Z'),
      });
    });
  });

  describe('performSave overlap', () => {
    const createMovingEditor = () => {
      const state = { markdown: '# First' };
      const editor = {
        getDocument: vi.fn((type: string) => {
          if (type === 'markdown') return state.markdown;
          if (type === 'json') {
            return { root: { children: [{ children: [], type: 'paragraph' }], type: 'root' } };
          }
          return null;
        }),
        setDocument: vi.fn(),
      } as any;
      return { editor, state };
    };

    const hangFirstSave = () => {
      type SaveResult = Awaited<ReturnType<typeof documentService.updateDocument>>;
      let resolveFirst!: (value: SaveResult) => void;
      const firstResult = new Promise<SaveResult>((resolve) => {
        resolveFirst = resolve;
      });
      vi.mocked(documentService.updateDocument)
        .mockImplementationOnce(() => firstResult)
        .mockResolvedValueOnce({
          historyAppended: false,
          id: 'doc-1',
          updatedAt: '2026-01-01T00:00:02.000Z',
        });
      return () =>
        resolveFirst({
          historyAppended: false,
          id: 'doc-1',
          updatedAt: '2026-01-01T00:00:01.000Z',
        });
    };

    it('waits for the in-flight save, then sends the later request with its own metadata and the committed version', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useDocumentStore());
      const { editor, state } = createMovingEditor();
      const resolveFirst = hangFirstSave();

      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Base',
          documentId: 'doc-1',
          editor,
          sourceType: 'page',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
        result.current.markDirty('doc-1');
      });

      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = result.current.performSave('doc-1', undefined, { saveSource: 'autosave' });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      state.markdown = '# Second';
      act(() => {
        result.current.handleContentChange();
        second = result.current.performSave(
          'doc-1',
          { title: 'Renamed' },
          { saveSource: 'manual' },
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(documentService.updateDocument).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveFirst();
        await Promise.all([first, second]);
      });

      expect(documentService.updateDocument).toHaveBeenCalledTimes(2);
      expect(documentService.updateDocument).toHaveBeenLastCalledWith(
        expect.objectContaining({
          content: '# Second',
          expectedUpdatedAt: new Date('2026-01-01T00:00:01.000Z'),
          saveSource: 'manual',
          title: 'Renamed',
        }),
      );
      expect(result.current.documents['doc-1']).toMatchObject({
        isDirty: false,
        lastSavedContent: '# Second',
        lastUpdatedTime: new Date('2026-01-01T00:00:02.000Z'),
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(documentService.updateDocument).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it('closeDocument flushes the pending autosave after the in-flight save and keeps the newer content', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useDocumentStore());
      const { editor, state } = createMovingEditor();
      const resolveFirst = hangFirstSave();

      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Base',
          documentId: 'doc-1',
          editor,
          sourceType: 'page',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
        result.current.markDirty('doc-1');
      });

      let first!: Promise<void>;
      act(() => {
        first = result.current.performSave('doc-1', undefined, { saveSource: 'autosave' });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      state.markdown = '# Second';
      act(() => {
        result.current.handleContentChange();
        result.current.closeDocument('doc-1');
      });
      expect(result.current.activeDocumentId).toBeUndefined();
      expect(result.current.documents['doc-1']).toBeDefined();

      await act(async () => {
        resolveFirst();
        await first;
        await result.current.getPendingSave('doc-1');
        await Promise.resolve();
      });

      expect(documentService.updateDocument).toHaveBeenCalledTimes(2);
      expect(documentService.updateDocument).toHaveBeenLastCalledWith(
        expect.objectContaining({
          content: '# Second',
          expectedUpdatedAt: new Date('2026-01-01T00:00:01.000Z'),
        }),
      );
      expect(result.current.documents['doc-1']).toBeUndefined();
      vi.useRealTimers();
    });

    it('flushes A into A when the editor is reused for B while A saves are queued', async () => {
      vi.useFakeTimers();
      const { editor, state } = createMovingEditor();
      const store = useDocumentStore.getState();
      const resolveFirst = hangFirstSave();
      store.initDocumentWithEditor({
        content: '# Base',
        documentId: 'doc-1',
        editor,
        sourceType: 'page',
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      store.markDirty('doc-1');
      const first = store.performSave('doc-1');
      await vi.advanceTimersByTimeAsync(0);
      state.markdown = '# Second';
      store.handleContentChange();
      store.closeDocument('doc-1');
      state.markdown = '# B';
      store.initDocumentWithEditor({
        content: '# B',
        documentId: 'doc-2',
        editor,
        sourceType: 'page',
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      resolveFirst();
      await first;
      await store.getPendingSave('doc-1');
      expect(documentService.updateDocument).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: 'doc-1',
          content: '# Second',
          expectedUpdatedAt: new Date('2026-01-01T00:00:01.000Z'),
        }),
      );
      expect(useDocumentStore.getState().documents['doc-2'].content).toBe('# B');
      vi.useRealTimers();
    });

    it('does not replay an autosave for a document with autoSave disabled', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useDocumentStore());
      const { editor, state } = createMovingEditor();
      const resolveFirst = hangFirstSave();

      act(() => {
        result.current.initDocumentWithEditor({
          autoSave: false,
          content: '# Base',
          documentId: 'doc-1',
          editor,
          sourceType: 'page',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
        result.current.markDirty('doc-1');
      });

      let first!: Promise<void>;
      act(() => {
        first = result.current.performSave('doc-1', undefined, { saveSource: 'manual' });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      state.markdown = '# Second';
      act(() => result.current.handleContentChange());
      await act(async () => {
        resolveFirst();
        await first;
        await vi.advanceTimersByTimeAsync(5000);
      });

      expect(documentService.updateDocument).toHaveBeenCalledTimes(1);
      expect(result.current.documents['doc-1']).toMatchObject({
        isDirty: true,
        lastSavedContent: '# First',
      });
      vi.useRealTimers();
    });

    it('re-arms the autosave when a CONFLICT leaves the draft unsaved on a personal doc', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useDocumentStore());
      const conflict = Object.assign(new Error('conflict'), { data: { code: 'CONFLICT' } });
      vi.mocked(documentService.updateDocument)
        .mockRejectedValueOnce(conflict)
        .mockRejectedValueOnce(conflict)
        .mockResolvedValueOnce({
          historyAppended: false,
          id: 'doc-1',
          updatedAt: '2026-01-03T00:00:00.000Z',
        });

      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Test',
          documentId: 'doc-1',
          editor: createValidMockEditor() as any,
          sourceType: 'page',
          updatedAt: new Date('2025-12-31T00:00:00.000Z'),
        });
        result.current.markDirty('doc-1');
      });

      await act(async () => {
        await result.current.performSave('doc-1', undefined, { saveSource: 'manual' });
      });
      expect(documentService.updateDocument).toHaveBeenCalledTimes(2);
      expect(result.current.documents['doc-1']).toMatchObject({
        isDirty: true,
        saveStatus: 'idle',
      });

      // The re-armed autosave is fire-and-forget behind the debounce. Flush it
      // explicitly instead of racing the fake clock, then await the save it
      // started, so the count below is about the re-arm and not about timers.
      act(() => {
        result.current.flushSave('doc-1');
      });
      await act(async () => {
        await result.current.getPendingSave('doc-1');
      });
      expect(documentService.updateDocument).toHaveBeenCalledTimes(3);
      expect(result.current.documents['doc-1']).toMatchObject({
        isDirty: false,
        saveStatus: 'saved',
      });
      vi.useRealTimers();
    });

    it('drops a CONFLICT reconciliation whose read lands after the identity moved on', async () => {
      const previousScope = 'user_previous:personal';
      const nextScope = 'user_next:personal';
      const scopeSpy = vi.spyOn(cacheScope, 'get').mockReturnValue(previousScope);
      const persistSpy = vi.spyOn(cacheScope, 'canPersist').mockReturnValue(true);

      try {
        const { result } = renderHook(() => useDocumentStore());
        const conflict = Object.assign(new Error('conflict'), { data: { code: 'CONFLICT' } });
        vi.mocked(documentService.updateDocument).mockRejectedValue(conflict);

        let resolveFetch!: (value: unknown) => void;
        vi.mocked(documentService.getDocumentById).mockImplementation(
          () => new Promise((resolve) => (resolveFetch = resolve)) as any,
        );

        // The editor holds an unsaved local draft the mock reports back verbatim.
        const savedEditorData = { root: { children: [], type: 'root' } };
        const draftEditorData = {
          root: { children: [{ children: [], type: 'paragraph' }], type: 'root' },
        };
        const editor = {
          ...createValidMockEditor(),
          getDocument: vi.fn((type: string) => {
            if (type === 'markdown') return '# Local draft';
            if (type === 'json') return draftEditorData;
            return null;
          }),
        };

        act(() => {
          result.current.initDocumentWithEditor({
            content: '# Saved',
            documentId: 'doc-1',
            editor: editor as any,
            editorData: savedEditorData,
            sourceType: 'page',
            updatedAt: new Date('2025-12-31T00:00:00.000Z'),
          });
          result.current.markDirty('doc-1');
        });

        let save!: Promise<unknown>;
        await act(async () => {
          save = result.current
            .performSave('doc-1', undefined, { saveSource: 'manual' })
            .catch(() => undefined);
        });

        // The account / workspace switches while the reconciliation read is in flight.
        scopeSpy.mockReturnValue(nextScope);
        await act(async () => {
          resolveFetch({
            content: '# Remote from the previous identity',
            id: 'doc-1',
            updatedAt: new Date('2026-01-05T00:00:00.000Z'),
          });
          await save;
        });

        // The previous identity's row must not reach the new identity's editor state…
        expect(result.current.documents['doc-1']).toMatchObject({
          content: '# Local draft',
          isDirty: true,
        });
        // …nor its replica memory or persisted partition.
        expect(useDocumentStore.getState().documentDetailMap['doc-1']).toBeUndefined();
        await waitFor(async () => {
          expect(
            await documentDetailResource.storage!.get({ queryKey: 'doc-1', scope: nextScope }),
          ).toBeUndefined();
        });
      } finally {
        scopeSpy.mockRestore();
        persistSpy.mockRestore();
      }
    });
  });
});
