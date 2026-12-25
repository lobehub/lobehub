import type { IEditor } from '@lobehub/editor';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { documentService } from '@/services/document';
import { useDocumentStore } from '@/store/document';

import { readPageDraft, usePageDraft } from './usePageDraft';

const pageState = vi.hoisted(() => ({
  documentId: 'doc' as string | undefined,
  editor: undefined as unknown,
  lockHealth: 'healthy' as 'healthy' | 'lost' | 'unstable',
  lockOwnerId: 'owner-1',
}));

vi.mock('./store', () => ({
  usePageEditorStore: (selector: (s: typeof pageState) => unknown) => selector(pageState),
}));
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  confirmModal: vi.fn(),
}));
vi.mock('@/services/document', () => ({
  documentService: { getDocumentById: vi.fn(), updateDocument: vi.fn() },
}));
vi.mock('@/services/notebook', () => ({ notebookService: {} }));

const body = (text: string) => ({
  root: { children: [{ children: [{ text, type: 'text' }], type: 'paragraph' }], type: 'root' },
});
const textOf = (data: unknown) =>
  (data as ReturnType<typeof body>).root.children[0].children[0].text;

const createTypingEditor = (initial: string) => {
  let text = initial;
  const spy = {
    getDocument: vi.fn((format: string): unknown => (format === 'json' ? body(text) : text)),
    setDocument: vi.fn((_format: string, data: unknown) => {
      text = textOf(typeof data === 'string' ? JSON.parse(data) : data);
    }),
  };
  return {
    editor: spy as unknown as IEditor,
    spy,
    type: (chars: string) => {
      text += chars;
      useDocumentStore.getState().markEditorChanged();
    },
  };
};

const openPage = async (lockHealth: typeof pageState.lockHealth) => {
  const typing = createTypingEditor('A');
  pageState.editor = typing.editor;
  pageState.lockHealth = lockHealth;
  useDocumentStore.getState().initDocumentWithEditor({
    content: 'A',
    documentId: 'doc',
    editor: typing.editor,
    editorData: body('A'),
    sourceType: 'page',
    updatedAt: new Date('2026-12-24T00:00:00Z'),
  });
  await useDocumentStore.getState().onEditorInit(typing.editor, 'doc');
  renderHook(() => usePageDraft());
  return typing;
};

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  useDocumentStore.setState({
    activeDocumentId: undefined,
    documentDetailMap: {},
    documents: {},
    editor: undefined,
  });
  // The lock is gone, so every save fails.
  vi.mocked(documentService.updateDocument).mockReset().mockRejectedValue(new Error('offline'));
});

afterEach(() => {
  for (const id of Object.keys(useDocumentStore.getState().documents)) {
    useDocumentStore.getState().discardEditorSync(id);
    useDocumentStore.getState().cancelDebouncedSave(id);
  }
  vi.useRealTimers();
  window.sessionStorage.clear();
});

describe('usePageDraft — while the lock is degraded', () => {
  it('keeps the recovery draft up with the typing, before any autosave reads the editor', async () => {
    const { type } = await openPage('lost');

    await act(async () => {
      type('B');
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(textOf(readPageDraft('doc')?.editorData)).toBe('AB');

    await act(async () => {
      type('C');
      type('D');
      await vi.advanceTimersByTimeAsync(600);
    });
    // A refresh now restores what was typed.
    expect(textOf(readPageDraft('doc')?.editorData)).toBe('ABCD');
  });

  it('still reads nothing on a keystroke while the lock is healthy', async () => {
    const { spy, type } = await openPage('healthy');
    spy.getDocument.mockClear();

    await act(async () => {
      type('B');
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(spy.getDocument).not.toHaveBeenCalled();
    expect(readPageDraft('doc')).toBeNull();
  });
});
