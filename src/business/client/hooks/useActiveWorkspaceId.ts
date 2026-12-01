'use client';

import { useMemo, useSyncExternalStore } from 'react';

import {
  getWorkspaceScopeState,
  resolveCurrentWorkspaceScope,
  resolveWorkspaceScope,
  subscribeWorkspaceScope,
} from '../workspace-scope';

/**
 * Imperative variant for call sites outside React (route loaders, store
 * actions). Reads the live URL so it is never one navigation behind.
 */
export const getActiveWorkspaceId = (): string | null => resolveCurrentWorkspaceScope().workspaceId;

/** Workspace id the current URL scopes requests to; `null` in personal context. */
export const useActiveWorkspaceId = (): string | null => {
  const { pathname, workspaces } = useSyncExternalStore(
    subscribeWorkspaceScope,
    getWorkspaceScopeState,
    getWorkspaceScopeState,
  );

  return useMemo(
    () => resolveWorkspaceScope(pathname, workspaces).workspaceId,
    [pathname, workspaces],
  );
};
