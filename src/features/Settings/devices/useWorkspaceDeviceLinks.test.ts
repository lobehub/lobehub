/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useWorkspaceDeviceLinks } from './useWorkspaceDeviceLinks';

const mocks = vi.hoisted(() => ({
  workspaces: [] as { id: string; name: string; slug: string }[],
}));

vi.mock('@/business/client/hooks/useWorkspaces', () => ({
  useWorkspaces: () => mocks.workspaces,
}));

afterEach(() => {
  mocks.workspaces = [];
});

describe('useWorkspaceDeviceLinks', () => {
  it('is empty when the caller belongs to no workspace (the hint stays hidden)', () => {
    const { result } = renderHook(() => useWorkspaceDeviceLinks());

    expect(result.current).toEqual([]);
  });

  it('maps every membership to its workspace device page', () => {
    mocks.workspaces = [
      { id: 'ws-1', name: 'Platform', slug: 'platform' },
      { id: 'ws-2', name: 'Lab', slug: 'lab' },
    ];

    const { result } = renderHook(() => useWorkspaceDeviceLinks());

    expect(result.current).toEqual([
      { id: 'ws-1', name: 'Platform', path: '/platform/settings/devices' },
      { id: 'ws-2', name: 'Lab', path: '/lab/settings/devices' },
    ]);
  });

  it('falls back to the slug when a workspace has no display name', () => {
    mocks.workspaces = [{ id: 'ws-1', name: '', slug: 'platform' }];

    const { result } = renderHook(() => useWorkspaceDeviceLinks());

    expect(result.current[0].name).toBe('platform');
  });
});
