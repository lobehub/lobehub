'use client';

import { useMemo, useSyncExternalStore } from 'react';

import {
  getWorkspaceScopeState,
  resolveCurrentWorkspaceScope,
  resolveWorkspaceScope,
  subscribeWorkspaceScope,
} from '../workspace-scope';

/**
 * Imperative variant for call sites outside React (URL builders, loaders).
 * Only a *known* workspace slug is returned, so navigation never prefixes an
 * unknown slug while the 404 boundary is rendering.
 */
export const getActiveWorkspaceSlug = (): string | null =>
  resolveCurrentWorkspaceScope().workspace?.slug ?? null;

/** Slug of the workspace the current URL scopes to; `null` in personal context. */
export const useActiveWorkspaceSlug = (): string | null => {
  const { pathname, workspaces } = useSyncExternalStore(
    subscribeWorkspaceScope,
    getWorkspaceScopeState,
    getWorkspaceScopeState,
  );

  return useMemo(
    () => resolveWorkspaceScope(pathname, workspaces).workspace?.slug ?? null,
    [pathname, workspaces],
  );
};
