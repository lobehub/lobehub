'use client';

import type { WorkspaceItem } from '@lobechat/database/schemas';
import { useMemo, useSyncExternalStore } from 'react';

import {
  getWorkspaceScopeState,
  resolveWorkspaceScope,
  subscribeWorkspaceScope,
} from '../workspace-scope';

export type WorkspaceListItem = WorkspaceItem & {
  /**
   * True when the caller is a non-primary member of a workspace whose paid
   * subscription has lapsed. The cloud override of `workspace.list` sets it;
   * open-source stub leaves it absent.
   */
  lockedOut?: boolean;
  plan?: 'business' | 'free' | 'pro';
  role?: string;
};

/**
 * The workspace the current URL points at, or `null` in personal context.
 *
 * Resolved from the URL slug plus the membership list — no request is issued
 * during render. `WorkspaceContextSlot` keeps the pathname in sync and
 * `useWorkspaces` publishes the list, so this hook only reads that snapshot.
 */
export const useActiveWorkspace = (): WorkspaceListItem | null => {
  const { pathname, workspaces } = useSyncExternalStore(
    subscribeWorkspaceScope,
    getWorkspaceScopeState,
    getWorkspaceScopeState,
  );

  return useMemo(
    () => resolveWorkspaceScope(pathname, workspaces).workspace,
    [pathname, workspaces],
  );
};
