import { localDatabase } from '@/libs/localDatabase';
import {
  definePagedReplica,
  defineReplica,
  identityOnlyScope,
  identityScopeOf,
  type ReplicaScope,
  stableQueryKey,
} from '@/libs/replica';

export { identityScopeOf };

/**
 * User memories belong to the user, not to a workspace: the server reads and
 * deletes them by user id alone (`buildUserMemoryWhere`). Partitioning their
 * replicas per workspace would let "purge all memories" in one workspace leave
 * another workspace's persisted copy to hydrate after a switch, so every
 * userMemory replica is partitioned by identity only — one `clear()` reaches
 * the rows written in every workspace, and a workspace switch keeps showing
 * the same user's memories.
 */
export const userMemoryIdentityScope: ReplicaScope = identityOnlyScope;

/**
 * How many distinct search / sort page sets each memory list keeps persisted
 * (`persist.maxEntries`). The query on screen is pinned by its mounted
 * `useSync`, so it is never evicted; older queries leave IndexedDB and memory
 * together, least recently used first, across reloads too.
 */
export const MAX_RECENT_MEMORY_QUERIES = 8;

/** `defineReplica` for a userMemory resource: always scoped per user. */
export const defineUserMemoryReplica: typeof defineReplica = (options) =>
  defineReplica({ ...options, scope: userMemoryIdentityScope });

/** `definePagedReplica` for a userMemory list: always scoped per user. */
export const defineUserMemoryPagedReplica: typeof definePagedReplica = (options) =>
  definePagedReplica({ ...options, scope: userMemoryIdentityScope });

/**
 * Wipe a slice's replicas for "delete all memories": memory, every persisted
 * row of the user and reads in flight (`clear()`). A storage failure leaves a
 * row the next session would hydrate back, so a failed purge is retried once.
 * Resolves `false` when a persisted row survived both attempts; the caller
 * (`purgeAllMemories`) surfaces that after its in-memory reset.
 */
export const clearReplicas = async (...clears: (() => Promise<boolean>)[]): Promise<boolean> => {
  let cleared = false;
  for (let attempt = 0; attempt < 2 && !cleared; attempt++) {
    const results = await Promise.all(clears.map((clear) => clear()));
    cleared = results.every(Boolean);
  }
  return cleared;
};

/**
 * Entry key of one memory list page set: the query (search, sort, filters)
 * without the page size. Every query is its own replica entry, so a query
 * switch never overwrites another query's pages and each query hydrates its
 * own persisted head page (the reducer only hydrates an empty entry). With no
 * separate replica `query`, the persisted row key equals the entry key.
 */
export const memoryListKey = <T extends { pageSize?: number; q?: string }>({
  pageSize: _pageSize,
  q,
  ...filters
}: T): string => stableQueryKey({ ...filters, q: q || undefined });

/** The part of a replica slice the user-wide purge needs (structural). */
export interface PurgeableReplica {
  clear: () => Promise<boolean>;
  /**
   * `clear()` for a scope that may not be active: purges its persisted rows
   * behind the writes already queued for it (`engine.clearScope`).
   */
  clearScope: (scope: string) => Promise<boolean>;
}

/**
 * `clearReplicas` for the user `user` (a `userMemoryIdentityScope` value).
 * For the active user (or none given) it is the ordinary `clear()`. For
 * another user — an account switch while "delete all memories" ran — it
 * purges that user's persisted partition without touching the active view,
 * so their next session cannot hydrate the deleted memories back.
 */
export const clearUserReplicas = (
  user: string | undefined,
  ...replicas: PurgeableReplica[]
): Promise<boolean> => {
  if (user === undefined || user === userMemoryIdentityScope.get())
    return clearReplicas(...replicas.map((replica) => replica.clear));

  return clearReplicas(...replicas.map((replica) => () => replica.clearScope(user)));
};

/**
 * Earlier versions persisted the memories retrieved for each visited topic.
 * Nothing reads or evicts those rows any more, so "delete all memories" drops
 * them by key prefix; otherwise deleted memories would stay on the device.
 */
export const clearRetiredTopicMemories = (): Promise<boolean> =>
  clearReplicas(() =>
    localDatabase.deleteByPrefix('query-projections', 'replica:userMemoryTopicMemories:').then(
      () => true,
      () => false,
    ),
  );
