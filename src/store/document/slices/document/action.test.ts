/**
 * @vitest-environment happy-dom
 *
 * The document detail is a replica: one row per document id, persisted per
 * identity scope, so the editor's first frame comes from the projection and the
 * network only confirms it. This suite drives the real sync path (SWR provider +
 * the app's scoped mutate) instead of poking the store.
 */
import { randomUUID } from 'node:crypto';

import type { IEditor } from '@lobehub/editor';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { createElement, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope, replicaSWRDriver } from '@/libs/replica';
import { documentService } from '@/services/document';

import { useDocumentStore } from '../../store';
import { documentDetailResource, MAX_PERSISTED_DOCUMENT_DETAILS } from './projection';
import {
  baseEditorData,
  detailSliceState,
  documentRow,
  pending,
  storedRow,
  wrapper,
} from './testUtils';

const mocks = vi.hoisted(() => ({
  activeWorkspaceId: null as string | null,
  upsertDocument: vi.fn(),
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  getActiveWorkspaceId: () => mocks.activeWorkspaceId,
  useActiveWorkspaceId: () => mocks.activeWorkspaceId,
}));

vi.mock('@/services/document', () => ({
  documentService: {
    getDocumentById: vi.fn(),
    updateDocument: vi.fn(),
  },
}));

vi.mock('@/store/page', () => ({
  pageActions: { upsertDocument: mocks.upsertDocument },
}));

const createEditor = () => ({
  getDocument: vi.fn((type: string) => {
    if (type === 'markdown') return '# Draft';
    if (type === 'json') return baseEditorData;
    return null;
  }),
  getLexicalEditor: vi.fn(),
  setDocument: vi.fn(),
});

const renderDocument = (
  documentId: string,
  editor: ReturnType<typeof createEditor>,
  options: Record<string, unknown> = {},
) =>
  renderHook(
    () =>
      useDocumentStore
        .getState()
        .useFetchDocument(documentId, { editor: editor as unknown as IEditor, ...options }),
    { wrapper },
  );

describe('document detail replica', () => {
  const scopes = new Set<string>();
  let scope = '';

  const useScope = (next: string) => {
    scope = next;
    scopes.add(next);
    vi.spyOn(cacheScope, 'get').mockImplementation(() => scope);
    vi.spyOn(cacheScope, 'use').mockImplementation(() => scope);
    vi.spyOn(cacheScope, 'canPersist').mockReturnValue(true);
  };

  beforeEach(() => {
    mocks.activeWorkspaceId = null;
    mocks.upsertDocument.mockClear();
    useScope(`document-user-${randomUUID()}:personal`);
    act(() => useDocumentStore.setState(detailSliceState()));
    vi.mocked(documentService.getDocumentById).mockReset();
    vi.mocked(documentService.updateDocument).mockReset();
  });

  afterEach(async () => {
    await Promise.all(
      [...scopes].map((value) =>
        Promise.all(
          ['doc-1', 'doc-2'].map((id) =>
            documentDetailResource.storage!.remove({ queryKey: id, scope: value }),
          ),
        ),
      ),
    );
    scopes.clear();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('paints the persisted document into the editor before the network answers', async () => {
    const cached = documentRow({ content: '# Cached' });
    await documentDetailResource.storage!.set(
      { queryKey: 'doc-1', scope },
      { data: { document: cached }, updatedAt: 1 },
    );
    vi.mocked(documentService.getDocumentById).mockImplementation(pending as any);

    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor);

    await waitFor(() =>
      expect(useDocumentStore.getState().documents['doc-1']?.content).toBe('# Cached'),
    );
    expect(useDocumentStore.getState().documentDetailMap['doc-1']).toEqual({ document: cached });
    expect(result.current.data?.content).toBe('# Cached');
    expect(result.current.isLoading).toBe(false);
    // The network request is still in flight; the frame did not wait for it.
    expect(result.current.isValidating).toBe(true);
    expect(editor.setDocument).not.toHaveBeenCalled();
  });

  it('adopts a fetched HTML page as HTML, keeping the editor and its saves out of it', async () => {
    const html = '<!doctype html><html><body>Report</body></html>';
    vi.mocked(documentService.getDocumentById).mockResolvedValue(
      documentRow({ content: html, editorData: null, fileType: 'custom/html' }) as any,
    );
    const editor = createEditor();
    renderDocument('doc-1', editor);

    await waitFor(() =>
      expect(useDocumentStore.getState().documents['doc-1']?.contentFormat).toBe('html'),
    );
    act(() => useDocumentStore.getState().handleContentChange());
    expect(useDocumentStore.getState().documents['doc-1']).toMatchObject({
      content: html,
      isDirty: false,
    });
  });

  it('adopts a newer server body over a dirty draft when the sync revalidates', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor, {
      sourceType: 'notebook',
      topicId: 'topic-1',
    });

    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    act(() => useDocumentStore.getState().handleContentChange());
    expect(useDocumentStore.getState().documents['doc-1'].isDirty).toBe(true);
    expect(useDocumentStore.getState().lastActiveTopicDocumentIdByTopicId).toEqual({
      'topic-1': 'doc-1',
    });

    vi.mocked(documentService.getDocumentById).mockResolvedValue(
      documentRow({
        content: '# Agent write',
        updatedAt: new Date('2026-01-03T00:00:00.000Z'),
      }) as any,
    );
    await act(async () => {
      await result.current.mutate();
    });

    expect(useDocumentStore.getState().documents['doc-1']).toMatchObject({
      content: '# Agent write',
      isDirty: false,
      lastSavedContent: '# Agent write',
      lastUpdatedTime: new Date('2026-01-03T00:00:00.000Z'),
      saveStatus: 'saved',
    });
  });

  it('keeps the dirty draft when only the server version moved', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor);

    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    act(() => useDocumentStore.getState().handleContentChange());

    vi.mocked(documentService.getDocumentById).mockResolvedValue(
      documentRow({ updatedAt: new Date('2026-01-05T00:00:00.000Z') }) as any,
    );
    await act(async () => {
      await result.current.mutate();
    });

    expect(useDocumentStore.getState().documents['doc-1']).toMatchObject({
      content: '# Draft',
      isDirty: true,
      lastSavedContent: '# Server',
      lastUpdatedTime: new Date('2026-01-05T00:00:00.000Z'),
    });
  });

  it('keeps edits typed during an in-flight save when a focus revalidation lands', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    let settleSave!: () => void;
    vi.mocked(documentService.updateDocument).mockReturnValue(
      new Promise((resolve) => {
        settleSave = () =>
          resolve({ historyAppended: false, id: 'doc-1', updatedAt: '2026-01-03T00:00:00.000Z' });
      }) as any,
    );
    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor);

    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    act(() => useDocumentStore.getState().handleContentChange());
    const save = useDocumentStore.getState().performSave('doc-1');
    await waitFor(() => expect(documentService.updateDocument).toHaveBeenCalled());

    // The server already committed the save, but its response has not arrived:
    // the read returns that row, which lacks what was typed since.
    vi.mocked(documentService.getDocumentById).mockResolvedValue(
      documentRow({
        content: '# Draft without the latest edits',
        updatedAt: new Date('2026-01-03T00:00:00.000Z'),
      }) as any,
    );
    await act(async () => {
      await result.current.mutate();
    });

    expect(useDocumentStore.getState().documents['doc-1']).toMatchObject({
      content: '# Draft',
      isDirty: true,
    });

    await act(async () => {
      settleSave();
      await save;
    });
  });

  it('adopts a newer writer read during an in-flight save once the save settles', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    let settleSave!: () => void;
    vi.mocked(documentService.updateDocument).mockReturnValue(
      new Promise((resolve) => {
        settleSave = () =>
          resolve({ historyAppended: false, id: 'doc-1', updatedAt: '2026-01-03T00:00:00.000Z' });
      }) as any,
    );
    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor);

    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    act(() => useDocumentStore.getState().handleContentChange());
    const save = useDocumentStore.getState().performSave('doc-1');
    await waitFor(() => expect(documentService.updateDocument).toHaveBeenCalled());

    // Another writer committed after this save; its row arrives first.
    const newer = new Date('2026-01-04T00:00:00.000Z');
    vi.mocked(documentService.getDocumentById).mockResolvedValue(
      documentRow({ content: '# Other writer', updatedAt: newer }) as any,
    );
    await act(async () => {
      await result.current.mutate();
    });
    expect(useDocumentStore.getState().documents['doc-1'].content).toBe('# Draft');

    await act(async () => {
      settleSave();
      await save;
    });

    expect(useDocumentStore.getState().documents['doc-1']).toMatchObject({
      content: '# Other writer',
      lastUpdatedTime: newer,
    });
    expect(useDocumentStore.getState().documentDetailMap['doc-1']?.document).toMatchObject({
      content: '# Other writer',
      updatedAt: newer,
    });
  });

  it('ignores a replayed row older than the version saved since', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    vi.mocked(documentService.updateDocument).mockResolvedValue({
      historyAppended: false,
      id: 'doc-1',
      updatedAt: '2026-01-06T00:00:00.000Z',
    } as any);
    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor);

    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    act(() => useDocumentStore.getState().handleContentChange());
    await act(async () => {
      await useDocumentStore.getState().performSave('doc-1');
    });
    expect(useDocumentStore.getState().documents['doc-1']).toMatchObject({
      content: '# Draft',
      isDirty: false,
      lastUpdatedTime: new Date('2026-01-06T00:00:00.000Z'),
    });

    vi.mocked(documentService.getDocumentById).mockResolvedValue(
      documentRow({ content: '# Server', updatedAt: new Date('2026-01-01T00:00:00.000Z') }) as any,
    );
    await act(async () => {
      await result.current.mutate();
    });

    expect(useDocumentStore.getState().documents['doc-1']).toMatchObject({
      content: '# Draft',
      isDirty: false,
      lastSavedContent: '# Draft',
      lastUpdatedTime: new Date('2026-01-06T00:00:00.000Z'),
    });
  });

  it('mirrors page metadata into the page store on the reconcile path', async () => {
    const first = documentRow();
    vi.mocked(documentService.getDocumentById).mockResolvedValue(first as any);
    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor, { sourceType: 'page' });

    await waitFor(() => expect(mocks.upsertDocument).toHaveBeenCalledWith(first));

    const newer = documentRow({ updatedAt: new Date('2026-01-07T00:00:00.000Z') });
    vi.mocked(documentService.getDocumentById).mockResolvedValue(newer as any);
    await act(async () => {
      await result.current.mutate();
    });

    expect(mocks.upsertDocument).toHaveBeenCalledWith(newer);
  });

  it('resolves a missing document to not found and never persists the marker', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(undefined as any);
    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor);

    await waitFor(() =>
      expect(useDocumentStore.getState().documentDetailMap['doc-1']).toEqual({ document: null }),
    );
    expect(result.current.data).toBeNull();
    // No editor entry is created for a document that does not exist.
    expect(useDocumentStore.getState().documents['doc-1']).toBeUndefined();
    expect(await storedRow('doc-1', scope)).toBeUndefined();
  });

  it('initializes the editor in the same commit that the projection lands in', async () => {
    const cached = documentRow({ content: '# Cached' });
    await documentDetailResource.storage!.set(
      { queryKey: 'doc-1', scope },
      { data: { document: cached }, updatedAt: 1 },
    );
    vi.mocked(documentService.getDocumentById).mockImplementation(pending as any);

    const editor = createEditor();
    const commits: Array<{ editorReady: boolean; view: boolean }> = [];
    const Probe = () => {
      const view = useDocumentStore((s) => Boolean(s.documentDetailMap['doc-1']));
      const editorReady = useDocumentStore((s) => Boolean(s.documents['doc-1']));
      commits.push({ editorReady, view });
      useDocumentStore((s) => s.useFetchDocument)('doc-1', {
        editor: editor as unknown as IEditor,
        sourceType: 'page',
      });
      return null;
    };

    render(createElement(Probe), { wrapper });
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());

    // No committed render may show the projection holding the document while the
    // editor state is still missing: that frame is the skeleton flash a repeat
    // visit is supposed to be free of.
    expect(commits.filter((c) => c.view && !c.editorReady)).toEqual([]);
    expect(useDocumentStore.getState().documents['doc-1']?.content).toBe('# Cached');
  });

  it('adopts an in-memory document once it becomes active after another document was open', async () => {
    vi.mocked(documentService.getDocumentById).mockImplementation(
      async (id: string) => documentRow({ id, content: `# ${id}` }) as any,
    );
    // Open doc-1, then leave it without closing: `activeDocumentId` stays on it,
    // as it does when the portal is closed.
    const first = renderDocument('doc-1', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    first.unmount();
    expect(useDocumentStore.getState().activeDocumentId).toBe('doc-1');

    // The portal body reads doc-2 before the editor mounts, so its entry is
    // already in memory and will not be written again.
    await act(async () => {
      await useDocumentStore.getState().prefetchDocument('doc-2');
    });
    vi.mocked(documentService.getDocumentById).mockImplementation(pending as any);

    // Mirror `DocumentIdMode`: the hook adopts in a layout effect, the component
    // claims `activeDocumentId` in a later passive effect.
    const editor = createEditor();
    const Probe = () => {
      useDocumentStore((s) => s.useFetchDocument)('doc-2', {
        editor: editor as unknown as IEditor,
        sourceType: 'notebook',
      });
      useEffect(() => {
        useDocumentStore.setState({ activeDocumentId: 'doc-2' });
      }, []);
      return null;
    };
    render(createElement(Probe), { wrapper });

    await waitFor(() =>
      expect(useDocumentStore.getState().documents['doc-2']?.content).toBe('# doc-2'),
    );
  });

  it('drops the previous identity’s document, projection and editor state included', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    const editor = createEditor();
    const sync = renderDocument('doc-1', editor);
    await waitFor(() =>
      expect(useDocumentStore.getState().documentDetailMap['doc-1']).toBeDefined(),
    );
    expect(useDocumentStore.getState().documents['doc-1']).toBeDefined();

    vi.mocked(documentService.getDocumentById).mockImplementation(pending as any);
    useScope(`document-user-${randomUUID()}:personal`);
    sync.rerender();

    await waitFor(() =>
      expect(useDocumentStore.getState().documentDetailMap['doc-1']).toBeUndefined(),
    );
    // The editor bucket derived from the previous identity goes with the
    // projection. `DocumentIdMode` gates "loaded" on `documents[id]`, so leaving
    // it behind keeps rendering the previous scope's body.
    expect(useDocumentStore.getState().documents['doc-1']).toBeUndefined();
  });

  it('drops every previous-identity editor entry on a scope reset, not only the mounted one', async () => {
    vi.mocked(documentService.getDocumentById).mockImplementation(
      async (id: string) => documentRow({ id }) as any,
    );
    const first = renderDocument('doc-1', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    // Leave doc-1 without closing it: its editor entry stays behind, inactive.
    first.unmount();
    act(() => useDocumentStore.setState({ activeDocumentId: undefined }));

    const second = renderDocument('doc-2', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-2']).toBeDefined());
    expect(useDocumentStore.getState().documents['doc-1']).toBeDefined();

    vi.mocked(documentService.getDocumentById).mockImplementation(pending as any);
    useScope(`document-user-${randomUUID()}:personal`);
    second.rerender();

    await waitFor(() => expect(useDocumentStore.getState().documentDetailMap).toEqual({}));
    // The inactive doc-1 entry is not watched by any mounted hook, yet it was
    // derived from the reset scope: revisiting it must not paint the old body.
    expect(useDocumentStore.getState().documents['doc-1']).toBeUndefined();
    expect(useDocumentStore.getState().documents['doc-2']).toBeUndefined();
  });

  it('drops an editor entry whose detail entry was evicted before the scope reset', async () => {
    vi.mocked(documentService.getDocumentById).mockImplementation(
      async (id: string) => documentRow({ id }) as any,
    );
    const first = renderDocument('doc-1', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    first.unmount();
    act(() => useDocumentStore.setState({ activeDocumentId: undefined }));

    // Opening more documents than the persisted cap evicts the unmounted doc-1
    // detail entry, while its editor row stays behind.
    for (let index = 0; index <= MAX_PERSISTED_DOCUMENT_DETAILS; index += 1) {
      await act(async () => {
        await useDocumentStore.getState().prefetchDocument(`doc-extra-${index}`);
      });
    }
    await waitFor(() =>
      expect(useDocumentStore.getState().documentDetailMap['doc-1']).toBeUndefined(),
    );
    expect(useDocumentStore.getState().documents['doc-1']).toBeDefined();

    vi.mocked(documentService.getDocumentById).mockImplementation(pending as any);
    useScope(`document-user-${randomUUID()}:personal`);
    const next = renderDocument('doc-2', createEditor());
    next.rerender();

    await waitFor(() => expect(useDocumentStore.getState().documentDetailMap).toEqual({}));
    // Reopening doc-1 in the new identity must not find the old body loaded.
    expect(useDocumentStore.getState().documents['doc-1']).toBeUndefined();
  });

  it('drops editor rows created outside the replica (highlight editor) on a scope reset', async () => {
    vi.mocked(documentService.getDocumentById).mockImplementation(
      async (id: string) => documentRow({ id }) as any,
    );
    // The highlight editor mirrors its buffer with `addDocument`, never through
    // `useFetchDocument`, so no detail entry is tied to this row.
    act(() =>
      useDocumentStore.getState().internal_dispatchDocument({
        id: 'doc-highlight',
        type: 'addDocument',
        value: { content: 'previous identity', lastSavedContent: 'previous identity' } as any,
      }),
    );
    const mounted = renderDocument('doc-2', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-2']).toBeDefined());

    vi.mocked(documentService.getDocumentById).mockImplementation(pending as any);
    useScope(`document-user-${randomUUID()}:personal`);
    mounted.rerender();

    await waitFor(() => expect(useDocumentStore.getState().documentDetailMap).toEqual({}));
    expect(useDocumentStore.getState().documents['doc-highlight']).toBeUndefined();
  });

  it('keeps no previous-identity editor state when the new scope’s fetch fails', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    const editor = createEditor();
    const sync = renderDocument('doc-1', editor);
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());

    // The new identity's read fails: nothing may fall back to the old body.
    vi.mocked(documentService.getDocumentById).mockRejectedValue(new Error('offline') as any);
    useScope(`document-user-${randomUUID()}:personal`);
    sync.rerender();

    await waitFor(() => expect(sync.result.current.error).toBeDefined());
    expect(useDocumentStore.getState().documentDetailMap['doc-1']).toBeUndefined();
    expect(useDocumentStore.getState().documents['doc-1']).toBeUndefined();
  });

  it('warms the replica for a hover prefetch so the next visit paints from storage', async () => {
    const prefetched = documentRow({ id: 'doc-2', content: '# Prefetched' });
    vi.mocked(documentService.getDocumentById).mockResolvedValue(prefetched as any);

    await act(async () => {
      await useDocumentStore.getState().prefetchDocument('doc-2');
    });

    expect(useDocumentStore.getState().documentDetailMap['doc-2']).toEqual({
      document: prefetched,
    });
    expect((await storedRow('doc-2', scope))?.data).toEqual({ document: prefetched });
  });

  it('does not leak a prefetch fetched under another identity into the new scope', async () => {
    const previousScope = scope;
    const prefetched = documentRow({ id: 'doc-2', content: '# Old identity' });
    let resolveFetch!: (value: unknown) => void;
    vi.mocked(documentService.getDocumentById).mockImplementation(
      () => new Promise((resolve) => (resolveFetch = resolve)) as any,
    );

    const inflight = useDocumentStore.getState().prefetchDocument('doc-2');
    // The identity switches while the request is in flight.
    useScope(`document-user-${randomUUID()}:personal`);
    resolveFetch(prefetched);
    await act(async () => {
      await inflight;
    });

    // The response was fetched under the previous identity, so it may not land
    // in the new identity's memory…
    expect(useDocumentStore.getState().documentDetailMap['doc-2']).toBeUndefined();
    expect(await storedRow('doc-2', scope)).toBeUndefined();
    // …nor in the previous identity's persisted partition.
    expect(await storedRow('doc-2', previousScope)).toBeUndefined();
  });

  it('evicts a previously persisted document when the server no longer has it', async () => {
    // Cached before the document was deleted / became inaccessible.
    const stale = documentRow({ content: '# Revoked' });
    await documentDetailResource.storage!.set(
      { queryKey: 'doc-1', scope },
      { data: { document: stale }, updatedAt: 1 },
    );
    vi.mocked(documentService.getDocumentById).mockResolvedValue(undefined as any);

    const editor = createEditor();
    const { result } = renderDocument('doc-1', editor);

    await waitFor(() =>
      expect(useDocumentStore.getState().documentDetailMap['doc-1']).toEqual({ document: null }),
    );
    expect(result.current.data).toBeNull();
    // The in-memory "not found" marker is kept, but the stale row is gone.
    await waitFor(async () => expect(await storedRow('doc-1', scope)).toBeUndefined());
  });

  it('evicts a cached document the viewer lost access to (FORBIDDEN)', async () => {
    // Cached while the page was readable; its creator has since made it private.
    const stale = documentRow({ content: '# Now private' });
    await documentDetailResource.storage!.set(
      { queryKey: 'doc-1', scope },
      { data: { document: stale }, updatedAt: 1 },
    );
    vi.mocked(documentService.getDocumentById).mockRejectedValue(
      Object.assign(new Error('forbidden'), { data: { code: 'FORBIDDEN' } }) as any,
    );

    const { result } = renderDocument('doc-1', createEditor());

    await waitFor(() => expect(result.current.error).toBeDefined());
    await waitFor(() =>
      expect(useDocumentStore.getState().documentDetailMap['doc-1']).toBeUndefined(),
    );
    expect(useDocumentStore.getState().documents['doc-1']).toBeUndefined();
    await waitFor(async () => expect(await storedRow('doc-1', scope)).toBeUndefined());
  });

  it('keeps the cached document when the read fails transiently', async () => {
    const cached = documentRow({ content: '# Cached' });
    await documentDetailResource.storage!.set(
      { queryKey: 'doc-1', scope },
      { data: { document: cached }, updatedAt: 1 },
    );
    vi.mocked(documentService.getDocumentById).mockRejectedValue(new Error('offline') as any);

    const { result } = renderDocument('doc-1', createEditor());

    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(useDocumentStore.getState().documentDetailMap['doc-1']).toEqual({ document: cached });
    expect((await storedRow('doc-1', scope))?.data).toEqual({ document: cached });
  });

  it('a reload cannot resurrect a document the server has dropped', async () => {
    const stale = documentRow({ content: '# Revoked' });
    await documentDetailResource.storage!.set(
      { queryKey: 'doc-1', scope },
      { data: { document: stale }, updatedAt: 1 },
    );
    vi.mocked(documentService.getDocumentById).mockResolvedValue(undefined as any);
    const first = renderDocument('doc-1', createEditor());
    await waitFor(async () => expect(await storedRow('doc-1', scope)).toBeUndefined());
    first.unmount();

    // Reload: memory is gone, so only the persisted projection could paint a
    // first frame — and the read that follows fails.
    act(() => useDocumentStore.setState(detailSliceState()));
    vi.mocked(documentService.getDocumentById).mockRejectedValue(new Error('offline') as any);
    const editor = createEditor();
    const second = renderDocument('doc-1', editor);
    await waitFor(() => expect(second.result.current.error).toBeDefined());

    expect(useDocumentStore.getState().documentDetailMap['doc-1']).toBeUndefined();
    expect(useDocumentStore.getState().documents['doc-1']).toBeUndefined();
    expect(editor.setDocument).not.toHaveBeenCalled();
  });

  it('revalidates on focus with a ~20s throttle', async () => {
    const spy = vi.spyOn(replicaSWRDriver, 'useQuery');
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    renderDocument('doc-1', createEditor());

    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());

    // The app-wide default focus throttle is five minutes; without the explicit
    // option another writer's edit would stay stale for minutes on a personal /
    // notebook document (no workspace-page SSE stream to close the gap).
    const syncCall = spy.mock.calls.find(
      ([, , options]) => (options as { revalidateOnFocus?: boolean })?.revalidateOnFocus,
    );
    expect(syncCall?.[2]).toMatchObject({
      focusThrottleInterval: 20_000,
      revalidateOnFocus: true,
    });
  });

  it('refreshes the persisted detail after a successful save', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    vi.mocked(documentService.updateDocument).mockResolvedValue({
      historyAppended: false,
      id: 'doc-1',
      updatedAt: '2026-01-08T00:00:00.000Z',
    } as any);

    renderDocument('doc-1', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());
    // Only the body the server returned on load is persisted so far.
    expect((await storedRow('doc-1', scope))?.data).toEqual({ document: documentRow() });

    act(() => useDocumentStore.getState().handleContentChange());
    await act(async () => {
      await useDocumentStore.getState().performSave('doc-1');
    });

    // The save is server-confirmed: the replica — and its IndexedDB row — now
    // hold the edited body, so a reload cannot paint the pre-edit one.
    const persisted = await storedRow('doc-1', scope);
    expect(persisted?.data).toEqual({
      document: expect.objectContaining({
        content: '# Draft',
        editorData: baseEditorData,
        updatedAt: new Date('2026-01-08T00:00:00.000Z'),
      }),
    });
  });

  it('mirrors a saved title and emoji into the persisted detail', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(
      documentRow({ filename: 'Old', metadata: { emoji: '📄' }, title: 'Old' }) as any,
    );
    vi.mocked(documentService.updateDocument).mockResolvedValue({
      historyAppended: false,
      id: 'doc-1',
      updatedAt: '2026-01-08T00:00:00.000Z',
    } as any);

    renderDocument('doc-1', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());

    await act(async () => {
      await useDocumentStore.getState().performSave('doc-1', { emoji: '🚀', title: 'New' });
    });

    const saved = expect.objectContaining({
      filename: 'New',
      metadata: { emoji: '🚀' },
      title: 'New',
    });
    expect(useDocumentStore.getState().documentDetailMap['doc-1']).toEqual({ document: saved });
    await waitFor(async () =>
      expect((await storedRow('doc-1', scope))?.data).toEqual({ document: saved }),
    );
  });

  it('does not let a sync that started before a save revert the saved detail', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    vi.mocked(documentService.updateDocument).mockResolvedValue({
      historyAppended: false,
      id: 'doc-1',
      updatedAt: '2026-01-08T00:00:00.000Z',
    } as any);

    const { result } = renderDocument('doc-1', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());

    // A focus / SSE revalidation starts and reads the pre-save row…
    let resolveFetch!: (value: unknown) => void;
    vi.mocked(documentService.getDocumentById).mockImplementation(
      () => new Promise((resolve) => (resolveFetch = resolve)) as any,
    );
    let revalidation!: Promise<unknown>;
    act(() => {
      revalidation = result.current.mutate();
    });
    await waitFor(() => expect(resolveFetch).toBeDefined());

    // …the save lands while it is in flight…
    act(() => useDocumentStore.getState().handleContentChange());
    await act(async () => {
      await useDocumentStore.getState().performSave('doc-1');
    });

    // …and the late response carries the older row.
    await act(async () => {
      resolveFetch(documentRow());
      await revalidation;
    });

    const saved = expect.objectContaining({
      content: '# Draft',
      updatedAt: new Date('2026-01-08T00:00:00.000Z'),
    });
    expect(useDocumentStore.getState().documentDetailMap['doc-1']).toEqual({ document: saved });
    await waitFor(async () =>
      expect((await storedRow('doc-1', scope))?.data).toEqual({ document: saved }),
    );
  });

  it('does not let a sync that started before an unversioned save revert it', async () => {
    vi.mocked(documentService.getDocumentById).mockResolvedValue(documentRow() as any);
    // An older server: the save result carries no `updatedAt`.
    vi.mocked(documentService.updateDocument).mockResolvedValue({
      historyAppended: false,
      id: 'doc-1',
    } as any);

    const { result } = renderDocument('doc-1', createEditor());
    await waitFor(() => expect(useDocumentStore.getState().documents['doc-1']).toBeDefined());

    let resolveFetch!: (value: unknown) => void;
    vi.mocked(documentService.getDocumentById).mockImplementation(
      () => new Promise((resolve) => (resolveFetch = resolve)) as any,
    );
    let revalidation!: Promise<unknown>;
    act(() => {
      revalidation = result.current.mutate();
    });
    await waitFor(() => expect(resolveFetch).toBeDefined());

    act(() => useDocumentStore.getState().handleContentChange());
    await act(async () => {
      await useDocumentStore.getState().performSave('doc-1');
    });

    // The late read carries the pre-save body with the very same timestamp.
    await act(async () => {
      resolveFetch(documentRow());
      await revalidation;
    });

    const saved = expect.objectContaining({ content: '# Draft' });
    expect(useDocumentStore.getState().documentDetailMap['doc-1']).toEqual({ document: saved });
    await waitFor(async () =>
      expect((await storedRow('doc-1', scope))?.data).toEqual({ document: saved }),
    );
  });

  it('refreshes an entry already in memory with a newer prefetched row', async () => {
    act(() =>
      useDocumentStore
        .getState()
        .internal_adoptDocumentDetail('doc-2', documentRow({ content: '# Old', id: 'doc-2' })),
    );
    const newer = documentRow({
      content: '# Newer',
      id: 'doc-2',
      updatedAt: new Date('2026-01-09T00:00:00.000Z'),
    });
    vi.mocked(documentService.getDocumentById).mockResolvedValue(newer as any);

    await act(() => useDocumentStore.getState().prefetchDocument('doc-2'));

    expect(useDocumentStore.getState().documentDetailMap['doc-2']).toEqual({ document: newer });
  });

  it('keeps a newer in-memory entry over an older prefetched row', async () => {
    const current = documentRow({
      content: '# Current',
      id: 'doc-2',
      updatedAt: new Date('2026-01-09T00:00:00.000Z'),
    });
    act(() => useDocumentStore.getState().internal_adoptDocumentDetail('doc-2', current));
    vi.mocked(documentService.getDocumentById).mockResolvedValue(
      documentRow({ content: '# Older', id: 'doc-2' }) as any,
    );

    await act(() => useDocumentStore.getState().prefetchDocument('doc-2'));

    expect(useDocumentStore.getState().documentDetailMap['doc-2']).toEqual({ document: current });
  });

  it('does not let a late prefetch overwrite the entry a sync already settled', async () => {
    const stale = documentRow({ id: 'doc-2', content: '# Stale prefetch' });
    let resolvePrefetch!: (value: unknown) => void;
    vi.mocked(documentService.getDocumentById)
      .mockImplementationOnce(() => new Promise((resolve) => (resolvePrefetch = resolve)) as any)
      .mockResolvedValue(undefined as any);

    const inflight = useDocumentStore.getState().prefetchDocument('doc-2');

    // Navigation starts the real sync, which settles the document as not-found.
    renderDocument('doc-2', createEditor());
    await waitFor(() =>
      expect(useDocumentStore.getState().documentDetailMap['doc-2']).toEqual({ document: null }),
    );

    // The prefetch resolves late and must not resurrect the dropped document.
    resolvePrefetch(stale);
    await act(async () => {
      await inflight;
    });

    expect(useDocumentStore.getState().documentDetailMap['doc-2']).toEqual({ document: null });
    expect(await storedRow('doc-2', scope)).toBeUndefined();
  });
});
