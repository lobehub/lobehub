import { toast } from '@lobehub/ui';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { documentService } from '@/services/document';

import { useDocumentStore } from '../../store';

// Mock services
vi.mock('@/services/document', () => ({
  documentService: {
    acquireDocumentLock: vi.fn().mockResolvedValue({ holderId: null, lockedByOther: false }),
    releaseDocumentLock: vi.fn().mockResolvedValue(undefined),
    snapshotPageVersion: vi.fn().mockResolvedValue(true),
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

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { error: vi.fn(), success: vi.fn() },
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

const refusal = { bodyBytes: 600_000, limit: 524_288, plan: 'free' };

describe('DocumentStore - Editor Actions (plan size limit)', () => {
  const limitError = () =>
    Object.assign(new Error('Over the limit'), {
      data: {
        code: 'BAD_REQUEST',
        errorData: { ...refusal, code: 'DocumentSizeLimitExceeded' },
      },
    });

  const initDirtyDoc = (result: { current: ReturnType<typeof useDocumentStore.getState> }) => {
    act(() => {
      result.current.initDocumentWithEditor({
        content: '# Test',
        documentId: 'doc-1',
        editor: createValidMockEditor() as any,
        sourceType: 'page',
      });
      result.current.markDirty('doc-1');
    });
  };

  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
    vi.mocked(documentService.updateDocument).mockReset().mockResolvedValue({
      historyAppended: false,
      id: 'doc-1',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const { result } = renderHook(() => useDocumentStore());
    act(() => {
      Object.keys(result.current.documents).forEach((id) => result.current.closeDocument(id));
    });
  });

  it('fails the save, keeps the page dirty, stores the refusal and does not retry', async () => {
    const { result } = renderHook(() => useDocumentStore());
    initDirtyDoc(result);
    const debounced = vi.fn();
    useDocumentStore.setState({ triggerDebouncedSave: debounced });
    vi.mocked(documentService.updateDocument).mockRejectedValueOnce(limitError());

    await act(async () => {
      await result.current.performSave('doc-1');
    });

    const doc = result.current.documents['doc-1'];
    expect(documentService.updateDocument).toHaveBeenCalledTimes(1);
    expect(debounced).not.toHaveBeenCalled();
    expect(doc.saveStatus).toBe('failed');
    expect(doc.isDirty).toBe(true);
    expect(doc.sizeLimitError).toEqual(refusal);
  });

  it('records the size a save reports', async () => {
    const { result } = renderHook(() => useDocumentStore());
    initDirtyDoc(result);
    const size = { bodyBytes: 430_000, limit: 524_288, plan: 'free', state: 'warn' as const };
    vi.mocked(documentService.updateDocument).mockResolvedValueOnce({
      historyAppended: false,
      id: 'doc-1',
      size,
      updatedAt: '2030-01-01T00:00:00.000Z',
    });

    await act(async () => {
      await result.current.performSave('doc-1');
    });

    expect(result.current.documents['doc-1'].size).toEqual(size);
  });

  // A save over 110% that did not grow the page is stored: blocked, not refused.
  it('keeps a stored but blocked page saved', async () => {
    const { result } = renderHook(() => useDocumentStore());
    initDirtyDoc(result);
    const size = { bodyBytes: 600_000, limit: 524_288, state: 'blocked' as const };
    vi.mocked(documentService.updateDocument).mockResolvedValueOnce({
      historyAppended: false,
      id: 'doc-1',
      size,
      updatedAt: '2030-01-01T00:00:00.000Z',
    });

    await act(async () => {
      await result.current.performSave('doc-1');
    });

    const doc = result.current.documents['doc-1'];
    expect(doc.saveStatus).toBe('saved');
    expect(doc.size).toEqual(size);
    expect(doc.sizeLimitError).toBeUndefined();
  });

  it('no longer reads the retired character limit refusal', async () => {
    const { result } = renderHook(() => useDocumentStore());
    initDirtyDoc(result);
    vi.mocked(documentService.updateDocument).mockRejectedValueOnce(
      Object.assign(new Error('Over the limit'), {
        data: {
          code: 'BAD_REQUEST',
          errorData: { actual: 120, code: 'DocumentCharLimitExceeded', limit: 100 },
        },
      }),
    );

    await act(async () => {
      await result.current.performSave('doc-1');
    });

    expect(result.current.documents['doc-1'].sizeLimitError).toBeUndefined();
  });

  it('clears the refusal once a later save succeeds', async () => {
    const { result } = renderHook(() => useDocumentStore());
    initDirtyDoc(result);
    vi.mocked(documentService.updateDocument).mockRejectedValueOnce(limitError());
    await act(async () => {
      await result.current.performSave('doc-1');
    });
    expect(result.current.documents['doc-1'].sizeLimitError).toBeDefined();

    vi.mocked(documentService.updateDocument).mockResolvedValueOnce({
      id: 'doc-1',
      updatedAt: '2030-01-01T00:00:00.000Z',
    } as any);
    await act(async () => {
      await result.current.performSave('doc-1');
    });

    const doc = result.current.documents['doc-1'];
    expect(doc.saveStatus).toBe('saved');
    expect(doc.sizeLimitError).toBeUndefined();
    expect(doc.isDirty).toBe(false);
  });

  it('keeps the refusal when only the title is saved', async () => {
    const { result } = renderHook(() => useDocumentStore());
    initDirtyDoc(result);
    vi.mocked(documentService.updateDocument).mockRejectedValueOnce(limitError());
    await act(async () => {
      await result.current.performSave('doc-1');
    });

    vi.mocked(documentService.updateDocument).mockResolvedValueOnce({
      id: 'doc-1',
      updatedAt: '2030-01-01T00:00:00.000Z',
    } as any);
    await act(async () => {
      await result.current.performSave('doc-1', { title: 'Renamed' }, { metadataOnly: true });
    });

    const doc = result.current.documents['doc-1'];
    expect(doc.saveStatus).toBe('failed');
    expect(doc.sizeLimitError).toEqual(refusal);
  });

  it('stays quiet on a refused autosave', async () => {
    const { result } = renderHook(() => useDocumentStore());
    initDirtyDoc(result);
    vi.mocked(documentService.updateDocument).mockRejectedValueOnce(limitError());

    await act(async () => {
      await result.current.performSave('doc-1', undefined, { saveSource: 'autosave' });
    });

    expect(toast.error).not.toHaveBeenCalled();
  });

  it('tells the user why a manual save did nothing', async () => {
    const { result } = renderHook(() => useDocumentStore());
    initDirtyDoc(result);
    vi.mocked(documentService.updateDocument).mockRejectedValueOnce(limitError());

    await act(async () => {
      await result.current.saveVersion('doc-1');
    });

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(result.current.documents['doc-1'].sizeLimitError).toEqual(refusal);
  });

  // A room page's body never goes through performSave, so the room relays the
  // server's refusal and the page shows it the same way.
  describe('room pages', () => {
    const roomRefusal = { bodyBytes: 6_000_000, limit: 5_242_880, plan: 'plus' };

    const initRoomDoc = (result: { current: ReturnType<typeof useDocumentStore.getState> }) => {
      act(() => {
        result.current.initDocumentWithEditor({
          content: '# Test',
          documentId: 'doc-1',
          editor: createValidMockEditor() as any,
          sourceType: 'page',
        });
        result.current.setDocumentCollab('doc-1', true);
      });
    };

    it('records the size the room relays', () => {
      const { result } = renderHook(() => useDocumentStore());
      initRoomDoc(result);
      const size = { bodyBytes: 6_000_000, limit: 5_242_880, state: 'blocked' as const };

      act(() => result.current.setDocumentSize('doc-1', size));

      expect(result.current.documents['doc-1'].size).toEqual(size);
    });

    it('fails the save status and stores the refusal the room relayed', () => {
      const { result } = renderHook(() => useDocumentStore());
      initRoomDoc(result);

      act(() => result.current.setSizeLimitRefusal('doc-1', roomRefusal));

      const doc = result.current.documents['doc-1'];
      expect(doc.saveStatus).toBe('failed');
      expect(doc.sizeLimitError).toEqual(roomRefusal);
      expect(toast.error).not.toHaveBeenCalled();
    });

    // The client cannot measure the room's page without serializing it: only
    // the server's word (a stored version, the room's size) clears a refusal.
    it('keeps the refusal while the room page changes', () => {
      const { result } = renderHook(() => useDocumentStore());
      initRoomDoc(result);
      act(() => result.current.setSizeLimitRefusal('doc-1', { bodyBytes: 6, limit: 3 }));

      act(() => result.current.handleContentChange());

      expect(result.current.documents['doc-1'].saveStatus).toBe('failed');
      expect(result.current.documents['doc-1'].sizeLimitError).toBeDefined();
    });

    // A page already over the limit is stored once it stops growing, while it
    // is still longer than the limit.
    it('clears the refusal when the server stores the still over-limit page', () => {
      const { result } = renderHook(() => useDocumentStore());
      initRoomDoc(result);
      act(() => result.current.setSizeLimitRefusal('doc-1', { bodyBytes: 6, limit: 3 }));
      act(() => result.current.handleContentChange());

      act(() => result.current.clearSizeLimitRefusal('doc-1'));

      const doc = result.current.documents['doc-1'];
      expect(doc.sizeLimitError).toBeUndefined();
      expect(doc.saveStatus).toBe('saved');
    });

    it('clears the refusal when a manual version of the over-limit page is stored', async () => {
      const { result } = renderHook(() => useDocumentStore());
      initRoomDoc(result);
      act(() => result.current.setSizeLimitRefusal('doc-1', { bodyBytes: 6, limit: 3 }));
      vi.mocked(documentService.snapshotPageVersion).mockResolvedValueOnce(undefined as any);

      await act(async () => {
        await result.current.saveVersion('doc-1');
      });

      const doc = result.current.documents['doc-1'];
      expect(doc.sizeLimitError).toBeUndefined();
      expect(doc.saveStatus).toBe('saved');
    });

    it('tells the user why a manual save of the room did nothing', async () => {
      const { result } = renderHook(() => useDocumentStore());
      initRoomDoc(result);
      vi.mocked(documentService.snapshotPageVersion).mockRejectedValueOnce(limitError());

      await act(async () => {
        await result.current.saveVersion('doc-1');
      });

      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(result.current.documents['doc-1'].sizeLimitError).toEqual(refusal);
    });
  });
});
