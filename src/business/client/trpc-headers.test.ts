import { beforeEach, describe, expect, it } from 'vitest';

import type { WorkspaceListItem } from './hooks/useActiveWorkspace';
import { getBusinessTrpcHeaders } from './trpc-headers';
import { setWorkspaceScopePathname, setWorkspaceScopeWorkspaces } from './workspace-scope';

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

describe('getBusinessTrpcHeaders', () => {
  it('sends X-Workspace-Id when the URL scopes to a known workspace', async () => {
    setWorkspaceScopeWorkspaces([workspace()]);
    goTo('/platform-tech/settings/devices');

    await expect(getBusinessTrpcHeaders()).resolves.toEqual({ 'X-Workspace-Id': 'ws-1' });
  });

  it('sends nothing in the personal context', async () => {
    setWorkspaceScopeWorkspaces([workspace()]);
    goTo('/settings/devices');

    await expect(getBusinessTrpcHeaders()).resolves.toEqual({});
  });

  it('sends nothing for a slug the user is not a member of', async () => {
    setWorkspaceScopeWorkspaces([workspace()]);
    goTo('/ghost/settings/devices');

    await expect(getBusinessTrpcHeaders()).resolves.toEqual({});
  });

  it('sends nothing before the workspace list has loaded', async () => {
    goTo('/platform-tech/settings/devices');

    await expect(getBusinessTrpcHeaders()).resolves.toEqual({});
  });
});
