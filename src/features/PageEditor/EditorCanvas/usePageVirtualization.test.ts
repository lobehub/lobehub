/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { usePageVirtualization } from './usePageVirtualization';

const store = vi.hoisted(() => ({ current: undefined as any }));
const flags = vi.hoisted(() => ({ largeDocument: true }));

vi.mock('@/store/document', () => ({
  useDocumentStore: (selector: (state: unknown) => unknown) => store.current(selector),
}));

const pageStore = vi.hoisted(() => ({ current: undefined as any }));

vi.mock('../store', () => ({
  usePageEditorStore: (selector: (state: unknown) => unknown) => pageStore.current(selector),
}));

vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: {
    enableLargeDocument: (s: { largeDocument: boolean }) => s.largeDocument,
  },
  useServerConfigStore: (selector: (state: unknown) => unknown) => selector(flags),
}));

const body = (blocks: number) => ({
  root: {
    children: Array.from({ length: blocks }, () => ({ children: [], type: 'paragraph' })),
    type: 'root',
  },
});

const LONG = body(400);
const SHORT = body(3);

const setDocument = (id: string, editorData: unknown, isDirty = false) =>
  act(() => {
    store.current.setState((s: any) => ({
      documents: { ...s.documents, [id]: { content: '', editorData, isDirty } },
    }));
  });

// The server row as the replica holds it: first the persisted one, then the
// one the network confirms.
const setServerRow = (id: string, editorData: unknown) =>
  act(() => {
    store.current.setState((s: any) => ({
      documentDetailMap: { ...s.documentDetailMap, [id]: { document: { editorData, id } } },
    }));
  });

describe('usePageVirtualization', () => {
  beforeEach(() => {
    flags.largeDocument = true;
    store.current = create(() => ({
      documentDetailMap: {} as Record<string, unknown>,
      documents: {} as Record<string, unknown>,
    }));
    pageStore.current = create(() => ({ collab: undefined as undefined | { edited?: boolean } }));
  });

  // Virtualizing a long page ships behind the large_document flag.
  it('keeps a long page on the standard surface while large documents are off', () => {
    flags.largeDocument = false;
    setDocument('doc-1', LONG);
    const { result } = renderHook(() => usePageVirtualization('doc-1'));

    expect(result.current).toBe(false);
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

  // A page that grew in a room since this browser cached it opens on the cached,
  // short row; the network row that follows is the real body.
  it('moves to the virtualized surface when the server row shows the cached body was stale', () => {
    setServerRow('doc-1', SHORT);
    setDocument('doc-1', SHORT);
    const { result } = renderHook(() => usePageVirtualization('doc-1'));
    expect(result.current).toBe(false);

    setServerRow('doc-1', LONG);
    expect(result.current).toBe(true);

    setServerRow('doc-1', SHORT);
    expect(result.current).toBe(true);
  });

  it('keeps the surface once the page was edited here', () => {
    setServerRow('doc-1', SHORT);
    setDocument('doc-1', SHORT);
    const { result } = renderHook(() => usePageVirtualization('doc-1'));

    setDocument('doc-1', SHORT, true);
    setDocument('doc-1', SHORT, false);
    setServerRow('doc-1', LONG);

    expect(result.current).toBe(false);
  });

  it('keeps the surface once this member edited the page in its room', () => {
    setServerRow('doc-1', SHORT);
    setDocument('doc-1', SHORT);
    const { result } = renderHook(() => usePageVirtualization('doc-1'));

    act(() => pageStore.current.setState({ collab: { edited: true } }));
    setServerRow('doc-1', LONG);

    expect(result.current).toBe(false);
  });

  it('does not follow a body that only grew in the editor', () => {
    setServerRow('doc-1', SHORT);
    setDocument('doc-1', SHORT);
    const { result } = renderHook(() => usePageVirtualization('doc-1'));

    setDocument('doc-1', LONG);

    expect(result.current).toBe(false);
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
