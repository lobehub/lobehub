import { workspaceService } from '@/services/workspace';

import type { WorkspaceListItem } from './hooks/useActiveWorkspace';
import { setWorkspaceScopeWorkspaces } from './workspace-scope';

/**
 * User-scoped cache of the workspace membership list.
 *
 * Not SWR: the SWR cache is partitioned by identity + workspace
 * (`useCacheScope`), so the list that tells us *which* workspace a URL means
 * would vanish exactly when the scope changes. Keeping it in a plain module
 * store makes it survive scope switches and keeps `X-Workspace-Id` resolvable
 * on every request. It is small (a handful of membership rows) and shared by
 * every consumer, so one fetch per session is enough.
 */
interface WorkspaceListState {
  data: WorkspaceListItem[] | undefined;
  error: unknown;
  isLoading: boolean;
}

export type WorkspaceListRow = Awaited<ReturnType<typeof workspaceService.listWorkspaces>>[number];

let state: WorkspaceListState = { data: undefined, error: undefined, isLoading: false };

let inflight: Promise<void> | null = null;

const listeners = new Set<() => void>();

const emit = (): void => {
  for (const listener of listeners) listener();
};

/**
 * `workspace.list` returns the membership row: the stored workspace plus the
 * caller's role. Cloud tags a row with a plan string; the self-hosted build has
 * no plans, and `WorkspaceListItem` only models the three tags the UI knows, so
 * anything else is dropped instead of narrowing the server contract.
 */
export const toWorkspaceListItem = (row: WorkspaceListRow): WorkspaceListItem => {
  const { plan, role, ...rest } = row;
  const item: WorkspaceListItem = { ...rest, role: role ?? undefined };

  if (plan === 'business' || plan === 'free' || plan === 'pro') item.plan = plan;

  return item;
};

export const getWorkspaceListState = (): WorkspaceListState => state;

export const subscribeWorkspaceList = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Fetch once; concurrent callers share the in-flight request. */
export const loadWorkspaceList = async (): Promise<void> => {
  if (inflight) return inflight;

  state = { ...state, error: undefined, isLoading: true };
  emit();

  inflight = workspaceService
    .listWorkspaces()
    .then(
      (rows) => {
        const items = rows.map(toWorkspaceListItem);
        state = { data: items, error: undefined, isLoading: false };
        // Publish before the final emit so the scope resolver (headers, hooks)
        // sees the list in the same tick the subscribers do.
        setWorkspaceScopeWorkspaces(items);
      },
      (error) => {
        state = { ...state, error, isLoading: false };
      },
    )
    .finally(() => {
      inflight = null;
      emit();
    });

  return inflight;
};

/** Test seam: reset the module cache between cases. */
export const resetWorkspaceList = (): void => {
  state = { data: undefined, error: undefined, isLoading: false };
  inflight = null;
  setWorkspaceScopeWorkspaces([]);
};
