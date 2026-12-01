/**
 * Active workspace scope for the self-hosted build.
 *
 * OSS has no cloud workspace store, so the scope is derived from two sources
 * that are always available client-side:
 *
 * - the URL (`/:workspaceSlug/...`), parsed with the same root-segment rules
 *   the router and `useWorkspaceUrlSync` use, and
 * - the membership list (`workspace.list`) that says which slugs belong to the
 *   signed-in user.
 *
 * `getBusinessTrpcHeaders` is not a hook, so the resolution is kept in a small
 * external store: `useWorkspaces` publishes the list, `WorkspaceContextSlot`
 * keeps the pathname in sync, and both the hooks (`useActiveWorkspace*`) and
 * the imperative header/loader call sites read the same snapshot.
 *
 * The list deliberately lives here instead of the SWR cache: SWR is partitioned
 * per identity + workspace, so entering a workspace would drop the very list
 * that resolves which workspace the URL means — the scope would blank, the
 * header would disappear, and the workspace's own data would never load.
 */

import { parseRootSegment, RESERVED_ROOT_SEGMENTS } from '@/features/Workspace/rootSegments';

import type { WorkspaceListItem } from './hooks/useActiveWorkspace';

export interface WorkspaceScopeState {
  /** Pathname the scope was last synced against. */
  pathname: string;
  /** Workspaces the signed-in user is an active member of. */
  workspaces: WorkspaceListItem[];
}

export interface ResolvedWorkspaceScope {
  /**
   * The first path segment when it *could* be a workspace slug — including an
   * unknown one, so a 404 boundary can still name it. `null` for personal and
   * reserved roots.
   */
  slug: string | null;
  /** The membership row when the slug resolves; `null` for personal/unknown. */
  workspace: WorkspaceListItem | null;
  /** Workspace id to send as `X-Workspace-Id`; `null` when out of scope. */
  workspaceId: string | null;
}

const readPathname = (): string => (typeof window === 'undefined' ? '' : window.location.pathname);

let state: WorkspaceScopeState = { pathname: readPathname(), workspaces: [] };

const listeners = new Set<() => void>();

const emit = (): void => {
  for (const listener of listeners) listener();
};

/**
 * Resolve a pathname to its workspace scope. Pure: the same inputs always give
 * the same answer, which is what the unit tests pin down.
 */
export const resolveWorkspaceScope = (
  pathname: string,
  workspaces: readonly WorkspaceListItem[],
): ResolvedWorkspaceScope => {
  const first = parseRootSegment(pathname);
  if (!first || RESERVED_ROOT_SEGMENTS.has(first)) {
    return { slug: null, workspace: null, workspaceId: null };
  }

  const workspace = workspaces.find((item) => item.slug === first) ?? null;

  return { slug: first, workspace, workspaceId: workspace?.id ?? null };
};

const sameWorkspaceList = (
  current: readonly WorkspaceListItem[],
  next: readonly WorkspaceListItem[],
): boolean =>
  current === next ||
  (current.length === next.length &&
    current.every((item, index) => {
      const other = next[index];
      return (
        item.id === other.id &&
        item.slug === other.slug &&
        item.name === other.name &&
        item.role === other.role &&
        item.avatar === other.avatar
      );
    }));

export const getWorkspaceScopeState = (): WorkspaceScopeState => state;

export const subscribeWorkspaceScope = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Update the pathname the scope follows (called from the router bridge). */
export const setWorkspaceScopePathname = (pathname: string): void => {
  if (pathname === state.pathname) return;
  state = { ...state, pathname };
  emit();
};

/** Publish a fresh membership list and re-render every scope subscriber. */
export const setWorkspaceScopeWorkspaces = (workspaces: WorkspaceListItem[]): void => {
  if (sameWorkspaceList(state.workspaces, workspaces)) return;
  state = { ...state, workspaces };
  emit();
};

/**
 * Current scope read from the live URL. Imperative call sites (the lambda
 * header resolver, route loaders) must use this rather than the synced
 * snapshot: the URL changes before the router bridge's effect runs.
 */
export const resolveCurrentWorkspaceScope = (): ResolvedWorkspaceScope =>
  resolveWorkspaceScope(readPathname() || state.pathname, state.workspaces);
