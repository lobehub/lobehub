'use client';

import { useSyncExternalStore } from 'react';

import { getWorkspaceListState, subscribeWorkspaceList } from '../workspace-list';

/**
 * Whether the membership list has not settled yet.
 *
 * The slug boundary uses this to hold a `/{slug}` route in its skeleton until
 * `workspace.list` answers — without it a known workspace looks "not found" for
 * the first paint. A settled failure is not "loading": the boundary then knows
 * the slug is unknown (403/404 territory) rather than still being fetched.
 */
export const useIsWorkspaceLoading = (): boolean => {
  const { data, error } = useSyncExternalStore(
    subscribeWorkspaceList,
    getWorkspaceListState,
    getWorkspaceListState,
  );

  return data === undefined && !error;
};
