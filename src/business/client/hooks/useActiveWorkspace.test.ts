import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { setWorkspaceScopePathname, setWorkspaceScopeWorkspaces } from '../workspace-scope';
import { useActiveWorkspace } from './useActiveWorkspace';
import { getActiveWorkspaceId, useActiveWorkspaceId } from './useActiveWorkspaceId';
import { getActiveWorkspaceSlug, useActiveWorkspaceSlug } from './useActiveWorkspaceSlug';

const workspaces = [
  { id: 'ws-1', name: 'Platform Tech', role: 'member', slug: 'platform-tech' },
  { id: 'ws-2', name: 'Ops', role: 'owner', slug: 'ops' },
] as any;

const goTo = (pathname: string) => {
  window.history.replaceState({}, '', pathname);
  setWorkspaceScopePathname(pathname);
};

beforeEach(() => {
  setWorkspaceScopeWorkspaces([]);
  goTo('/');
});

describe('useActiveWorkspace', () => {
  it('returns the workspace the URL points at, id / slug / name / role included', () => {
    act(() => {
      setWorkspaceScopeWorkspaces(workspaces);
      goTo('/platform-tech/settings/devices');
    });

    const { result } = renderHook(() => useActiveWorkspace());

    expect(result.current).toMatchObject({
      id: 'ws-1',
      name: 'Platform Tech',
      role: 'member',
      slug: 'platform-tech',
    });
  });

  it('returns null in the personal context', () => {
    act(() => {
      setWorkspaceScopeWorkspaces(workspaces);
      goTo('/settings/devices');
    });

    const { result } = renderHook(() => useActiveWorkspace());

    expect(result.current).toBeNull();
  });

  it('returns null for a slug the user is not a member of', () => {
    act(() => {
      setWorkspaceScopeWorkspaces(workspaces);
      goTo('/ghost/settings/devices');
    });

    const { result } = renderHook(() => useActiveWorkspace());

    expect(result.current).toBeNull();
  });

  it('follows a scope change while mounted', () => {
    act(() => {
      setWorkspaceScopeWorkspaces(workspaces);
      goTo('/');
    });

    const { result } = renderHook(() => useActiveWorkspace());
    expect(result.current).toBeNull();

    act(() => goTo('/ops'));

    expect(result.current).toMatchObject({ id: 'ws-2', slug: 'ops' });
  });
});

describe('useActiveWorkspaceId / useActiveWorkspaceSlug', () => {
  it('expose the id and slug of the URL scope', () => {
    act(() => {
      setWorkspaceScopeWorkspaces(workspaces);
      goTo('/platform-tech/settings/devices');
    });

    expect(renderHook(() => useActiveWorkspaceId()).result.current).toBe('ws-1');
    expect(renderHook(() => useActiveWorkspaceSlug()).result.current).toBe('platform-tech');
  });

  it('return null in the personal context', () => {
    act(() => {
      setWorkspaceScopeWorkspaces(workspaces);
      goTo('/settings/devices');
    });

    expect(renderHook(() => useActiveWorkspaceId()).result.current).toBeNull();
    expect(renderHook(() => useActiveWorkspaceSlug()).result.current).toBeNull();
  });

  it('resolve imperatively from the live URL', () => {
    setWorkspaceScopeWorkspaces(workspaces);
    goTo('/ops/settings/devices');

    expect(getActiveWorkspaceId()).toBe('ws-2');
    expect(getActiveWorkspaceSlug()).toBe('ops');
  });
});
