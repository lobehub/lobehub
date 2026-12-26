import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { revalidateReplica } from '@/libs/replica';
import { documentDetailResource } from '@/store/document/slices/document/projection';

import { useResourceEvents } from './useResourceEvents';

const mockPageEditorState: { current: Record<string, unknown> } = { current: {} };

vi.mock('./store', () => ({
  usePageEditorStore: (selector: any) => selector(mockPageEditorState.current),
}));

vi.mock('@/store/page', () => ({
  pageSelectors: {
    getDocumentById: (id: string | undefined) => () =>
      id ? { id, workspaceId: 'ws-1' } : undefined,
  },
  usePageStore: (selector: any) => selector({}),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: any) => selector({}),
}));

vi.mock('@/store/user/slices/auth/selectors', () => ({
  userProfileSelectors: { userId: () => 'user-1' },
}));

vi.mock('@/libs/replica', () => ({
  revalidateReplica: vi.fn(async () => undefined),
}));

vi.mock('@/store/document/slices/document/projection', () => ({
  documentDetailResource: { name: 'documentDetail' },
}));

vi.mock('@/store/documentComment', () => ({
  documentCommentActions: {
    revalidateForCommentEvent: vi.fn(),
    revalidateLikeSummary: vi.fn(),
  },
}));

vi.mock('@/services/document', () => ({
  documentService: {
    getDocumentLock: vi.fn(async () => ({ expiresAt: null, holderId: null, ownerId: null })),
  },
}));

vi.mock('@/services/_auth', () => ({
  createHeaderWithAuth: vi.fn(async () => ({})),
}));

vi.mock('@/business/client/trpc-headers', () => ({
  getBusinessTrpcHeaders: vi.fn(async () => ({ 'X-Workspace-Id': 'ws-1' })),
}));

const jsonResponse = (status: number) =>
  new Response(JSON.stringify({ error: 'nope' }), {
    headers: { 'Content-Type': 'application/json' },
    status,
  });

const streamRequests = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/webapi/document/events'));

describe('useResourceEvents — stream the server refuses', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.mocked(revalidateReplica).mockClear();
    mockPageEditorState.current = {
      documentId: 'docs_gone',
      lockOwnerId: 'page:docs_gone:a',
      setLockState: vi.fn(),
    };
    fetchMock = vi.fn(async () => jsonResponse(404));
    vi.stubGlobal('fetch', fetchMock);
    process.on('unhandledRejection', onUnhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    unhandled.length = 0;
    vi.unstubAllGlobals();
  });

  it('re-reads the document on 404 so the page can settle on its not-found state', async () => {
    renderHook(() => useResourceEvents());

    await waitFor(() => {
      expect(revalidateReplica).toHaveBeenCalledWith(documentDetailResource, 'docs_gone');
    });
    expect(streamRequests(fetchMock)).toHaveLength(1);
  });

  it('does not reopen a refused stream when the lock owner changes', async () => {
    const { rerender } = renderHook(() => useResourceEvents());
    await waitFor(() => expect(revalidateReplica).toHaveBeenCalledTimes(1));

    // Joining the collab room mints a new lock owner id.
    mockPageEditorState.current = {
      ...mockPageEditorState.current,
      lockOwnerId: 'room:docs_gone:b',
    };
    rerender();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(streamRequests(fetchMock)).toHaveLength(1);
  });

  it('opens the stream again for another page', async () => {
    const { rerender } = renderHook(() => useResourceEvents());
    await waitFor(() => expect(revalidateReplica).toHaveBeenCalledTimes(1));

    mockPageEditorState.current = { ...mockPageEditorState.current, documentId: 'docs_next' };
    rerender();

    await waitFor(() => expect(streamRequests(fetchMock)).toHaveLength(2));
    expect(String(streamRequests(fetchMock)[1][0])).toContain('documentId=docs_next');
  });

  it('handles 403 like 404 and never leaks the failure as an unhandled rejection', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(403));
    renderHook(() => useResourceEvents());

    await waitFor(() => {
      expect(revalidateReplica).toHaveBeenCalledWith(documentDetailResource, 'docs_gone');
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(unhandled).toEqual([]);
  });

  it('keeps the document as is when the stream fails for a transient reason', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(503));
    const { rerender } = renderHook(() => useResourceEvents());
    await waitFor(() => expect(streamRequests(fetchMock)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(revalidateReplica).not.toHaveBeenCalled();

    // A 5xx is not remembered as closed: the next (re)subscription tries again.
    mockPageEditorState.current = { ...mockPageEditorState.current, setLockState: vi.fn() };
    rerender();
    await waitFor(() => expect(streamRequests(fetchMock)).toHaveLength(2));
  });
});
