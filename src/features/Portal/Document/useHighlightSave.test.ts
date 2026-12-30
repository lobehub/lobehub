import { toast } from '@lobehub/ui';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDocumentStore } from '@/store/document';

import { resetRefusedDraftsForTests, useHighlightSave } from './useHighlightSave';

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('~base-ui-stubs')).baseUiStubs,
}));

const mockUpdateDocument = vi.hoisted(() => vi.fn());

vi.mock('@/services/document', () => ({
  documentService: { updateDocument: mockUpdateDocument },
}));

const mockInvalidateDocumentMutation = vi.hoisted(() => vi.fn());

vi.mock('@/services/document/invalidation', () => ({
  invalidateDocumentMutation: mockInvalidateDocumentMutation,
}));

const mockMutate = vi.hoisted(() => vi.fn());

vi.mock('@/libs/swr', () => ({
  mutate: mockMutate,
}));

describe('useHighlightSave', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards expectedUpdatedAt from the row it rendered from', async () => {
    const updatedAt = new Date('2024-01-01T00:00:00.000Z');
    mockUpdateDocument.mockResolvedValue({ updatedAt: '2024-01-02T00:00:00.000Z' });
    const onSaved = vi.fn();

    const { result } = renderHook(() =>
      useHighlightSave({
        content: 'before',
        documentId: 'doc-1',
        onSaveStart: () => onSaved,
        updatedAt,
      }),
    );

    act(() => result.current.handleChange('after'));
    await act(() => result.current.handleSave());

    expect(mockUpdateDocument).toHaveBeenCalledWith({
      content: 'after',
      expectedUpdatedAt: updatedAt,
      id: 'doc-1',
      saveSource: 'manual',
    });
    expect(onSaved).toHaveBeenCalledWith('after', '2024-01-02T00:00:00.000Z');
  });

  it('saves under the lock id of this edit session', async () => {
    mockUpdateDocument.mockResolvedValue({});
    const { result } = renderHook(() =>
      useHighlightSave({
        content: 'before',
        documentId: 'doc-1',
        lockOwnerId: 'page:me',
        onSaveStart: () => vi.fn(),
      }),
    );

    act(() => result.current.handleChange('after'));
    await act(() => result.current.handleSave());

    expect(mockUpdateDocument.mock.calls[0][0]).toMatchObject({ lockOwnerId: 'page:me' });
  });

  it('starts the commit before the write is awaited', async () => {
    let answer: (value: unknown) => void = () => {};
    mockUpdateDocument.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const onSaved = vi.fn();
    const onSaveStart = vi.fn(() => onSaved);

    const { result } = renderHook(() =>
      useHighlightSave({ content: 'before', documentId: 'doc-1', onSaveStart }),
    );

    act(() => result.current.handleChange('after'));
    let save: Promise<void> = Promise.resolve();
    act(() => {
      save = result.current.handleSave();
    });
    await act(async () => {});

    // The caller captures the identity the write runs under before it settles.
    expect(onSaveStart).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();

    await act(async () => {
      answer({ updatedAt: '2024-01-02T00:00:00.000Z' });
      await save;
    });
    expect(onSaved).toHaveBeenCalledWith('after', '2024-01-02T00:00:00.000Z');
  });

  it('omits expectedUpdatedAt when the row has no known version yet', async () => {
    mockUpdateDocument.mockResolvedValue({ updatedAt: '2024-01-02T00:00:00.000Z' });
    const onSaved = vi.fn();

    const { result } = renderHook(() =>
      useHighlightSave({
        content: 'before',
        documentId: 'doc-1',
        onSaveStart: () => onSaved,
        updatedAt: undefined,
      }),
    );

    act(() => result.current.handleChange('after'));
    await act(() => result.current.handleSave());

    expect(mockUpdateDocument).toHaveBeenCalledWith({
      content: 'after',
      id: 'doc-1',
      saveSource: 'manual',
    });
  });

  it('pins the next save to the version the previous save committed before the prop catches up', async () => {
    const updatedAt = new Date('2024-01-01T00:00:00.000Z');
    mockUpdateDocument.mockResolvedValue({ updatedAt: '2024-01-02T00:00:00.000Z' });
    const onSaved = vi.fn();

    const { result } = renderHook(() =>
      useHighlightSave({
        content: 'before',
        documentId: 'doc-1',
        onSaveStart: () => onSaved,
        updatedAt,
      }),
    );

    act(() => result.current.handleChange('after'));
    await act(() => result.current.handleSave());
    act(() => result.current.handleChange('after again'));
    await act(() => result.current.handleSave());

    expect(mockUpdateDocument).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: 'after again',
        expectedUpdatedAt: new Date('2024-01-02T00:00:00.000Z'),
      }),
    );
  });

  it('follows a new updatedAt prop after a save', async () => {
    mockUpdateDocument.mockResolvedValue({ updatedAt: '2024-01-02T00:00:00.000Z' });
    const onSaved = vi.fn();

    const { result, rerender } = renderHook(
      ({ updatedAt }: { updatedAt: Date }) =>
        useHighlightSave({
          content: 'before',
          documentId: 'doc-1',
          onSaveStart: () => onSaved,
          updatedAt,
        }),
      { initialProps: { updatedAt: new Date('2024-01-01T00:00:00.000Z') } },
    );

    act(() => result.current.handleChange('after'));
    await act(() => result.current.handleSave());
    rerender({ updatedAt: new Date('2024-01-03T00:00:00.000Z') });
    act(() => result.current.handleChange('after again'));
    await act(() => result.current.handleSave());

    expect(mockUpdateDocument).toHaveBeenLastCalledWith(
      expect.objectContaining({ expectedUpdatedAt: new Date('2024-01-03T00:00:00.000Z') }),
    );
  });

  it('invalidates the document caches and toasts on CONFLICT', async () => {
    const updatedAt = new Date('2024-01-01T00:00:00.000Z');
    mockUpdateDocument.mockRejectedValue({ data: { code: 'CONFLICT' } });
    const onSaved = vi.fn();

    const { result } = renderHook(() =>
      useHighlightSave({
        content: 'before',
        documentId: 'doc-1',
        onSaveStart: () => onSaved,
        updatedAt,
      }),
    );

    act(() => result.current.handleChange('after'));
    await act(() => result.current.handleSave());

    expect(mockInvalidateDocumentMutation).toHaveBeenCalledWith({ documentId: 'doc-1' });
    expect(toast.error).toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(result.current.editingValue).toBe('before');
  });
  it('adopts a refreshed remote body instead of submitting the old draft with its version', async () => {
    const onSaved = vi.fn();
    const { result, rerender } = renderHook(
      (props) => useHighlightSave({ ...props, documentId: 'doc-1', onSaveStart: () => onSaved }),
      { initialProps: { content: 'base', updatedAt: new Date('2024-01-01') } },
    );
    act(() => result.current.handleChange('local draft'));
    rerender({ content: 'remote body', updatedAt: new Date('2024-01-02') });
    await act(() => result.current.handleSave());
    expect(result.current.editingValue).toBe('remote body');
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('keeps the draft after a metadata-only remote refresh', async () => {
    const { result, rerender } = renderHook(
      (props) => useHighlightSave({ ...props, documentId: 'doc-1', onSaveStart: () => vi.fn() }),
      { initialProps: { content: 'base', updatedAt: new Date('2024-01-01') } },
    );
    act(() => result.current.handleChange('local draft'));
    rerender({ content: 'base', updatedAt: new Date('2024-01-02') });
    await act(() => result.current.handleSave());
    expect(mockUpdateDocument).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: 'local draft',
        expectedUpdatedAt: new Date('2024-01-02'),
      }),
    );
  });

  it('serializes overlapping saves and preserves the newest edit', async () => {
    let resolveFirst!: (value: { updatedAt: string }) => void;
    mockUpdateDocument.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    mockUpdateDocument.mockResolvedValue({ updatedAt: '2024-01-03T00:00:00.000Z' });
    const { result } = renderHook(() =>
      useHighlightSave({
        content: 'base',
        documentId: 'doc-1',
        onSaveStart: () => vi.fn(),
        updatedAt: new Date('2024-01-01'),
      }),
    );
    act(() => result.current.handleChange('first'));
    let first!: Promise<void>;
    act(() => {
      first = result.current.handleSave();
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => result.current.handleChange('second'));
    let second!: Promise<void>;
    act(() => {
      second = result.current.handleSave();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockUpdateDocument).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFirst({ updatedAt: '2024-01-02T00:00:00.000Z' });
      await Promise.all([first, second]);
    });
    expect(mockUpdateDocument).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: 'second',
        expectedUpdatedAt: new Date('2024-01-02'),
      }),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });
  it('flushes the latest draft on unmount after an in-flight save', async () => {
    let resolveFirst!: (value: { updatedAt: string }) => void;
    mockUpdateDocument.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    mockUpdateDocument.mockResolvedValue({ updatedAt: '2024-01-03T00:00:00.000Z' });
    const { result, unmount } = renderHook(() =>
      useHighlightSave({
        content: 'base',
        documentId: 'doc-1',
        onSaveStart: () => vi.fn(),
        updatedAt: new Date('2024-01-01'),
      }),
    );
    act(() => result.current.handleChange('first'));
    let first!: Promise<void>;
    act(() => {
      first = result.current.handleSave();
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => result.current.handleChange('second'));
    unmount();
    await act(async () => {
      await Promise.resolve();
      resolveFirst({ updatedAt: '2024-01-02T00:00:00.000Z' });
      await first;
      await Promise.resolve();
    });
    expect(mockUpdateDocument).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: 'second',
        expectedUpdatedAt: new Date('2024-01-02'),
      }),
    );
  });

  it('ignores an old conflict after a newer remote row was adopted and edited', async () => {
    let rejectFirst!: (error: unknown) => void;
    mockUpdateDocument.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const { result, rerender } = renderHook(
      (props) => useHighlightSave({ ...props, documentId: 'doc-1', onSaveStart: () => vi.fn() }),
      { initialProps: { content: 'base', updatedAt: new Date('2024-01-01') } },
    );
    act(() => result.current.handleChange('old draft'));
    let first!: Promise<void>;
    act(() => {
      first = result.current.handleSave();
    });
    await act(async () => {
      await Promise.resolve();
    });
    rerender({ content: 'remote', updatedAt: new Date('2024-01-02') });
    act(() => result.current.handleChange('new remote draft'));
    await act(async () => {
      rejectFirst({ data: { code: 'CONFLICT' } });
      await first;
    });
    expect(result.current.editingValue).toBe('new remote draft');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reports each save on the document entry, a failed one included', async () => {
    act(() =>
      useDocumentStore.getState().internal_dispatchDocument({
        id: 'doc-1',
        type: 'addDocument',
        value: { content: 'before', lastSavedContent: 'before', sourceType: 'notebook' },
      }),
    );
    const status = () => useDocumentStore.getState().documents['doc-1'].saveStatus;
    const { result } = renderHook(() =>
      useHighlightSave({ content: 'before', documentId: 'doc-1', onSaveStart: () => vi.fn() }),
    );

    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    mockUpdateDocument.mockRejectedValueOnce(new Error('offline'));
    act(() => result.current.handleChange('after'));
    await act(() => result.current.handleSave());
    expect(status()).toBe('failed');

    mockUpdateDocument.mockResolvedValueOnce({ updatedAt: '2024-01-02T00:00:00.000Z' });
    await act(() => result.current.handleSave());
    expect(status()).toBe('saved');
    act(() => useDocumentStore.getState().closeDocument('doc-1'));
  });

  describe('plan size limit', () => {
    const refusal = { bodyBytes: 600_000, limit: 524_288, plan: 'free' };
    const limitError = () =>
      Object.assign(new Error('Over the limit'), {
        data: {
          code: 'BAD_REQUEST',
          errorData: { ...refusal, code: 'DocumentSizeLimitExceeded' },
        },
      });

    const seedStoreDocument = () =>
      act(() => {
        useDocumentStore.getState().internal_dispatchDocument({
          id: 'doc-1',
          type: 'addDocument',
          value: { content: 'before', lastSavedContent: 'before', sourceType: 'notebook' },
        });
      });

    beforeEach(() => {
      resetRefusedDraftsForTests();
      act(() => useDocumentStore.getState().closeDocument('doc-1'));
    });

    const updatedAt = new Date('2024-01-01T00:00:00.000Z');

    const refuseDraft = async () => {
      mockUpdateDocument.mockRejectedValueOnce(limitError());
      const editor = renderHook(() =>
        useHighlightSave({
          content: 'before',
          documentId: 'doc-1',
          onSaveStart: () => vi.fn(),
          updatedAt,
        }),
      );
      act(() => editor.result.current.handleChange('after'));
      await act(() => editor.result.current.handleSave());
      // The unmount flush retries the same refused draft.
      mockUpdateDocument.mockRejectedValueOnce(limitError());
      editor.unmount();
      await act(async () => {});
      // Closing the portal drops the document's store entry.
      act(() => useDocumentStore.getState().closeDocument('doc-1'));
    };

    it('reopens a refused draft and its banner after the editor unmounts', async () => {
      await refuseDraft();
      seedStoreDocument();

      const { result } = renderHook(() =>
        useHighlightSave({
          content: 'before',
          documentId: 'doc-1',
          onSaveStart: () => vi.fn(),
          updatedAt,
        }),
      );

      expect(result.current.editingValue).toBe('after');
      expect(useDocumentStore.getState().documents['doc-1'].sizeLimitError).toMatchObject({
        limit: 524_288,
      });
    });

    it('keeps warning before the page unloads after the editor unmounts', async () => {
      await refuseDraft();

      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
    });

    it('stops warning before unload once no refused draft is kept', async () => {
      await refuseDraft();
      resetRefusedDraftsForTests();

      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
    });

    it('drops a refused draft once the document has a newer version', async () => {
      await refuseDraft();
      seedStoreDocument();

      const { result } = renderHook(() =>
        useHighlightSave({
          content: 'remote',
          documentId: 'doc-1',
          onSaveStart: () => vi.fn(),
          updatedAt: new Date('2024-01-03T00:00:00.000Z'),
        }),
      );

      expect(result.current.editingValue).toBe('remote');
      expect(useDocumentStore.getState().documents['doc-1'].sizeLimitError).toBeUndefined();
    });

    it('forgets a refused draft edited back to the saved body', async () => {
      seedStoreDocument();
      mockUpdateDocument.mockRejectedValueOnce(limitError());
      const first = renderHook(() =>
        useHighlightSave({
          content: 'before',
          documentId: 'doc-1',
          onSaveStart: () => vi.fn(),
          updatedAt,
        }),
      );
      act(() => first.result.current.handleChange('after'));
      await act(() => first.result.current.handleSave());
      act(() => first.result.current.handleChange('before'));
      expect(useDocumentStore.getState().documents['doc-1'].sizeLimitError).toBeUndefined();
      first.unmount();
      await act(async () => {});

      const { result } = renderHook(() =>
        useHighlightSave({
          content: 'before',
          documentId: 'doc-1',
          onSaveStart: () => vi.fn(),
          updatedAt,
        }),
      );
      expect(result.current.editingValue).toBe('before');
    });

    it('records the refusal, keeps the buffer and toasts on a manual save', async () => {
      seedStoreDocument();
      mockUpdateDocument.mockRejectedValueOnce(limitError());
      const { result } = renderHook(() =>
        useHighlightSave({ content: 'before', documentId: 'doc-1', onSaveStart: () => vi.fn() }),
      );

      act(() => result.current.handleChange('after'));
      await act(() => result.current.handleSave());

      expect(result.current.editingValue).toBe('after');
      expect(useDocumentStore.getState().documents['doc-1'].sizeLimitError).toEqual(refusal);
      expect(toast.error).toHaveBeenCalledTimes(1);
    });

    it('stays quiet when an autosave is refused', async () => {
      vi.useFakeTimers();
      seedStoreDocument();
      mockUpdateDocument.mockRejectedValueOnce(limitError());
      const { result } = renderHook(() =>
        useHighlightSave({ content: 'before', documentId: 'doc-1', onSaveStart: () => vi.fn() }),
      );

      act(() => result.current.handleChange('after'));
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      vi.useRealTimers();

      expect(mockUpdateDocument).toHaveBeenCalledWith(
        expect.objectContaining({ saveSource: 'autosave' }),
      );
      expect(useDocumentStore.getState().documents['doc-1'].sizeLimitError).toBeDefined();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('records the size a save reports', async () => {
      seedStoreDocument();
      const size = { bodyBytes: 430_000, limit: 524_288, state: 'warn' as const };
      mockUpdateDocument.mockResolvedValueOnce({ size, updatedAt: '2024-01-02T00:00:00.000Z' });
      const { result } = renderHook(() =>
        useHighlightSave({ content: 'before', documentId: 'doc-1', onSaveStart: () => vi.fn() }),
      );

      act(() => result.current.handleChange('after'));
      await act(() => result.current.handleSave());

      expect(useDocumentStore.getState().documents['doc-1'].size).toEqual(size);
    });

    it('clears the refusal once a later save succeeds', async () => {
      seedStoreDocument();
      mockUpdateDocument
        .mockRejectedValueOnce(limitError())
        .mockResolvedValueOnce({ updatedAt: '2024-01-02T00:00:00.000Z' });
      const { result } = renderHook(() =>
        useHighlightSave({ content: 'before', documentId: 'doc-1', onSaveStart: () => vi.fn() }),
      );

      act(() => result.current.handleChange('after'));
      await act(() => result.current.handleSave());
      act(() => result.current.handleChange('short'));
      await act(() => result.current.handleSave());

      expect(useDocumentStore.getState().documents['doc-1'].sizeLimitError).toBeUndefined();
    });
  });
});
