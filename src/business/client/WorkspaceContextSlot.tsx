'use client';

import { isDesktop } from '@lobechat/const';
import { memo, type PropsWithChildren, useLayoutEffect } from 'react';

import { useWorkspaceSyncPathname } from '@/features/Workspace/useWorkspaceSyncPathname';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

import { useWorkspaces } from './hooks/useWorkspaces';
import { setWorkspaceScopePathname } from './workspace-scope';

/**
 * Keeps the client-side workspace scope in sync for the self-hosted build.
 *
 * The URL is the source of truth for the active workspace, and `workspace.list`
 * says which slugs it may scope to. Both are published into the scope store
 * here — one mount above every route — so `getBusinessTrpcHeaders` can send
 * `X-Workspace-Id` and `useActiveWorkspace*` resolve without a render-time
 * request. Cloud replaces this slot with its own workspace provider.
 */
const WorkspaceScopeSync = memo(() => {
  const pathname = useWorkspaceSyncPathname();
  const isLogin = useUserStore(authSelectors.isLogin);

  // `useWorkspaces` publishes the membership list; mounting it here keeps the
  // list warm on every surface (personal settings included) and gates the
  // request on a signed-in session. Desktop is always considered signed in, as
  // on the device list.
  useWorkspaces({ enabled: isLogin || isDesktop });

  // `useLayoutEffect`: consumers of `useActiveWorkspace*` read the synced
  // pathname, and a paint with the previous route's scope would render the
  // wrong workspace (or none) for one frame after navigation.
  useLayoutEffect(() => {
    setWorkspaceScopePathname(pathname);
  }, [pathname]);

  return null;
});

WorkspaceScopeSync.displayName = 'WorkspaceScopeSync';

export default function WorkspaceContextSlot({ children }: PropsWithChildren) {
  return (
    <>
      <WorkspaceScopeSync />
      {children}
    </>
  );
}
