/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useKnowledgeBaseStore } from '@/store/library';
import { initialKnowledgeBaseState } from '@/store/library/slices/crud/initialState';

import { useDeletedLibraryRedirect } from './useDeletedLibraryRedirect';

const mocks = vi.hoisted(() => ({ workspaceSlug: null as string | null }));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => mocks.workspaceSlug,
}));

const markDeleted = (id: string) =>
  act(() => useKnowledgeBaseStore.setState({ deletedKnowledgeBaseIds: [id] }));

describe('useDeletedLibraryRedirect', () => {
  beforeEach(() => {
    mocks.workspaceSlug = null;
    useKnowledgeBaseStore.setState(initialKnowledgeBaseState);
  });

  it('sends the open library to the index as soon as it is deleted', () => {
    const { result } = renderHook(() => useDeletedLibraryRedirect('kb-1'));
    expect(result.current).toBeNull();

    markDeleted('kb-1');

    expect(result.current).toBe('/resource/library');
  });

  it('stays inside the workspace', () => {
    mocks.workspaceSlug = 'acme';
    const { result } = renderHook(() => useDeletedLibraryRedirect('kb-1'));

    markDeleted('kb-1');

    expect(result.current).toBe('/acme/resource/library');
  });

  it('ignores the deletion of another library', () => {
    const { result } = renderHook(() => useDeletedLibraryRedirect('kb-1'));

    markDeleted('kb-2');

    expect(result.current).toBeNull();
  });
});
