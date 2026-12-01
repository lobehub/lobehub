import { useEffect, useSyncExternalStore } from 'react';

import {
  getWorkspaceListState,
  loadWorkspaceList,
  subscribeWorkspaceList,
} from '../workspace-list';
import type { WorkspaceListItem } from './useActiveWorkspace';

export interface UseWorkspacesOptions {
  /**
   * Skip the request until it can succeed (e.g. while signed out). Defaults to
   * `true` so existing call sites keep their behaviour.
   */
  enabled?: boolean;
}

/**
 * Workspaces the signed-in user is an active member of.
 *
 * Self-hosted deployments have no cloud workspace backend, but the admin
 * console does create real workspace / membership rows. Reading them through
 * `workspace.list` (membership-scoped) is what fills the device-share picker,
 * workspace-aware navigation, and the URL → `X-Workspace-Id` scope.
 *
 * Reads the user-scoped module store rather than SWR (see `workspace-list.ts`):
 * the SWR cache is partitioned per workspace, and this list is what resolves
 * which workspace is active.
 */
export const useWorkspaces = (options: UseWorkspacesOptions = {}): WorkspaceListItem[] => {
  const { enabled = true } = options;
  const { data, error, isLoading } = useSyncExternalStore(
    subscribeWorkspaceList,
    getWorkspaceListState,
    getWorkspaceListState,
  );

  useEffect(() => {
    if (!enabled) return;
    // A failed attempt is not retried automatically; a reload or the next
    // explicit refresh starts a fresh request.
    if (data !== undefined || error || isLoading) return;

    void loadWorkspaceList();
  }, [data, enabled, error, isLoading]);

  return data ?? [];
};
