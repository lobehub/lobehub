import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resetWorkspaceList } from '../workspace-list';
import { useWorkspaces } from './useWorkspaces';

const { listWorkspaces } = vi.hoisted(() => ({ listWorkspaces: vi.fn() }));

vi.mock('@/services/workspace', () => ({ workspaceService: { listWorkspaces } }));

beforeEach(() => {
  resetWorkspaceList();
  listWorkspaces.mockReset();
});

describe('useWorkspaces', () => {
  it('returns [] while there is no data (a user without workspaces)', async () => {
    listWorkspaces.mockResolvedValue([]);

    const { result } = renderHook(() => useWorkspaces());
    expect(result.current).toEqual([]);

    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual([]);
  });

  it('returns the real workspace rows, role included', async () => {
    listWorkspaces.mockResolvedValue([
      { id: 'ws-1', name: 'Team A', role: 'member', slug: 'team-a' },
    ]);

    const { result } = renderHook(() => useWorkspaces());

    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toMatchObject({ id: 'ws-1', name: 'Team A', role: 'member' });
  });

  it('keeps only the plan tags the UI models', async () => {
    listWorkspaces.mockResolvedValue([
      { id: 'ws-1', name: 'Team A', plan: 'pro', role: 'member', slug: 'team-a' },
      { id: 'ws-2', name: 'Team B', plan: 'enterprise', role: 'owner', slug: 'team-b' },
    ]);

    const { result } = renderHook(() => useWorkspaces());

    await waitFor(() => expect(result.current).toHaveLength(2));
    expect(result.current[0].plan).toBe('pro');
    expect(result.current[1]).not.toHaveProperty('plan');
  });

  it('shares one request across mounts and keeps the list after unmount', async () => {
    listWorkspaces.mockResolvedValue([{ id: 'ws-1', name: 'Team A', slug: 'team-a' }]);

    const first = renderHook(() => useWorkspaces());
    await waitFor(() => expect(first.result.current).toHaveLength(1));
    first.unmount();

    const second = renderHook(() => useWorkspaces());
    expect(second.result.current).toHaveLength(1);
    expect(listWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('does not request while disabled', async () => {
    const { result } = renderHook(() => useWorkspaces({ enabled: false }));

    expect(result.current).toEqual([]);
    expect(listWorkspaces).not.toHaveBeenCalled();
  });
});
