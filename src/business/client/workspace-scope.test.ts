import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkspaceListItem } from './hooks/useActiveWorkspace';
import {
  resolveCurrentWorkspaceScope,
  resolveWorkspaceScope,
  setWorkspaceScopePathname,
  setWorkspaceScopeWorkspaces,
  subscribeWorkspaceScope,
} from './workspace-scope';

const workspace = (overrides: Partial<WorkspaceListItem> = {}): WorkspaceListItem =>
  ({
    id: 'ws-1',
    name: 'Platform Tech',
    slug: 'platform-tech',
    ...overrides,
  }) as WorkspaceListItem;

const goTo = (pathname: string) => {
  window.history.replaceState({}, '', pathname);
  setWorkspaceScopePathname(pathname);
};

beforeEach(() => {
  setWorkspaceScopeWorkspaces([]);
  goTo('/');
});

describe('resolveWorkspaceScope', () => {
  it('stays personal on reserved roots even when a workspace slug looks similar', () => {
    const workspaces = [
      workspace({ slug: 'settings' }),
      workspace({ slug: 'agent' }),
      workspace({ slug: 'admin' }),
    ];

    expect(resolveWorkspaceScope('/', workspaces)).toEqual({
      slug: null,
      workspace: null,
      workspaceId: null,
    });
    expect(resolveWorkspaceScope('/settings/devices', workspaces).workspaceId).toBeNull();
    expect(resolveWorkspaceScope('/agent/agt_123', workspaces).workspaceId).toBeNull();
    expect(resolveWorkspaceScope('/admin/workspaces', workspaces).workspaceId).toBeNull();
  });

  it('resolves a known slug from the workspace root and from a nested page', () => {
    const ws = workspace();
    const workspaces = [ws];

    expect(resolveWorkspaceScope('/platform-tech', workspaces)).toEqual({
      slug: 'platform-tech',
      workspace: ws,
      workspaceId: 'ws-1',
    });
    expect(resolveWorkspaceScope('/platform-tech/settings/devices', workspaces).workspaceId).toBe(
      'ws-1',
    );
  });

  it('does not resolve before the membership list has loaded', () => {
    expect(resolveWorkspaceScope('/platform-tech/settings/devices', []).workspaceId).toBeNull();
  });

  it('names an unknown slug without inventing a workspace id', () => {
    expect(resolveWorkspaceScope('/ghost/settings/devices', [workspace()])).toEqual({
      slug: 'ghost',
      workspace: null,
      workspaceId: null,
    });
  });

  it('matches the slug exactly, not by prefix', () => {
    expect(
      resolveWorkspaceScope('/platform/settings/devices', [workspace()]).workspaceId,
    ).toBeNull();
  });
});

describe('workspace scope store', () => {
  it('resolves the current scope from the live URL', () => {
    setWorkspaceScopeWorkspaces([workspace()]);
    goTo('/platform-tech/settings/devices');

    expect(resolveCurrentWorkspaceScope().workspaceId).toBe('ws-1');
    expect(resolveCurrentWorkspaceScope().workspace?.name).toBe('Platform Tech');
  });

  it('falls back to personal when the URL leaves the workspace', () => {
    setWorkspaceScopeWorkspaces([workspace()]);
    goTo('/platform-tech/settings/devices');
    expect(resolveCurrentWorkspaceScope().workspaceId).toBe('ws-1');

    goTo('/settings/devices');
    expect(resolveCurrentWorkspaceScope().workspaceId).toBeNull();
  });

  it('notifies subscribers when the list or pathname changes', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkspaceScope(listener);

    setWorkspaceScopeWorkspaces([workspace()]);
    expect(listener).toHaveBeenCalledTimes(1);

    // Same content: no spurious render.
    setWorkspaceScopeWorkspaces([workspace()]);
    expect(listener).toHaveBeenCalledTimes(1);

    goTo('/platform-tech');
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    setWorkspaceScopeWorkspaces([]);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
