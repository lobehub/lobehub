/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { usePageVirtualization } from './usePageVirtualization';

const store = vi.hoisted(() => ({ current: undefined as any }));

vi.mock('@/store/document', () => ({
  useDocumentStore: (selector: (state: unknown) => unknown) => store.current(selector),
}));

const body = (blocks: number) => ({
  root: {
    children: Array.from({ length: blocks }, () => ({ children: [], type: 'paragraph' })),
    type: 'root',
  },
});

const LONG = body(400);
const SHORT = body(3);

const setDocument = (id: string, editorData: unknown) =>
  act(() => {
    store.current.setState((s: any) => ({
      documents: { ...s.documents, [id]: { content: '', editorData } },
    }));
  });

describe('usePageVirtualization', () => {
  beforeEach(() => {
    store.current = create(() => ({ documents: {} as Record<string, unknown> }));
  });

  it('stays on the standard surface until the body loads, then virtualizes a long one', () => {
    const { result } = renderHook(() => usePageVirtualization('doc-1'));
    expect(result.current).toBe(false);

    setDocument('doc-1', LONG);
    expect(result.current).toBe(true);
  });

  it('keeps a short page on the standard surface', () => {
    setDocument('doc-1', SHORT);
    const { result } = renderHook(() => usePageVirtualization('doc-1'));

    expect(result.current).toBe(false);
  });

  it('decides once per document, whatever the body becomes', () => {
    setDocument('doc-1', LONG);
    const { result } = renderHook(() => usePageVirtualization('doc-1'));
    expect(result.current).toBe(true);

    setDocument('doc-1', SHORT);
    expect(result.current).toBe(true);
  });

  it('decides again for another document', () => {
    setDocument('doc-1', LONG);
    setDocument('doc-2', SHORT);
    const { rerender, result } = renderHook(({ id }) => usePageVirtualization(id), {
      initialProps: { id: 'doc-1' },
    });
    expect(result.current).toBe(true);

    rerender({ id: 'doc-2' });
    expect(result.current).toBe(false);
  });

  it('stays on the standard surface without a document', () => {
    const { result } = renderHook(() => usePageVirtualization(undefined));

    expect(result.current).toBe(false);
  });
});
