import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadWorkspaceList, resetWorkspaceList } from '../workspace-list';
import { useIsWorkspaceLoading } from './useIsWorkspaceLoading';

const { listWorkspaces } = vi.hoisted(() => ({ listWorkspaces: vi.fn() }));

vi.mock('@/services/workspace', () => ({ workspaceService: { listWorkspaces } }));

beforeEach(() => {
  resetWorkspaceList();
  listWorkspaces.mockReset();
});

describe('useIsWorkspaceLoading', () => {
  it('stays loading until the membership list settles, then reports ready', async () => {
    listWorkspaces.mockResolvedValue([{ id: 'ws-1', name: 'Team A', slug: 'team-a' }]);

    const { result } = renderHook(() => useIsWorkspaceLoading());
    expect(result.current).toBe(true);

    await act(async () => {
      await loadWorkspaceList();
    });

    expect(result.current).toBe(false);
  });

  it('reports ready after a failed fetch so an unknown slug can render not-found', async () => {
    listWorkspaces.mockRejectedValue(new Error('boom'));

    const { result } = renderHook(() => useIsWorkspaceLoading());

    await act(async () => {
      await loadWorkspaceList();
    });

    expect(result.current).toBe(false);
  });
});
