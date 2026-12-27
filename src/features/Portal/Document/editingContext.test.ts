import { act, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentEditingProvider, useDocumentEditing } from './editingContext';

const mocks = vi.hoisted(() => ({
  dirty: false,
  documentId: 'doc_1' as string | undefined,
  performSave: vi.fn(),
}));

vi.mock('./documentViewContext', () => ({ useResolvedDocumentId: () => mocks.documentId }));
vi.mock('@/store/document', () => ({
  useDocumentStore: {
    getState: () => ({
      documents: { doc_1: { isDirty: mocks.dirty } },
      performSave: mocks.performSave,
    }),
  },
}));

const setup = () =>
  renderHook(() => useDocumentEditing(), {
    wrapper: ({ children }: PropsWithChildren) =>
      createElement(DocumentEditingProvider, null, children),
  });

describe('DocumentEditingProvider', () => {
  beforeEach(() => {
    mocks.dirty = false;
    mocks.documentId = 'doc_1';
    mocks.performSave.mockClear();
  });

  it('opens for reading, and another document opens for reading again', () => {
    const { rerender, result } = setup();
    expect(result.current.editing).toBe(false);

    act(() => result.current.startEditing());
    expect(result.current.editing).toBe(true);

    mocks.documentId = 'doc_2';
    rerender();
    expect(result.current.editing).toBe(false);
  });

  it('saves the last keystrokes on finishing, and nothing when there are none', () => {
    const { result } = setup();
    act(() => result.current.startEditing());
    act(() => result.current.finishEditing());
    expect(result.current.editing).toBe(false);
    expect(mocks.performSave).not.toHaveBeenCalled();

    mocks.dirty = true;
    act(() => result.current.startEditing());
    act(() => result.current.finishEditing());
    expect(mocks.performSave).toHaveBeenCalledWith('doc_1', undefined, { saveSource: 'autosave' });
  });
});
