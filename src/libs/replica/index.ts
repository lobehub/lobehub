import {
  definePagedReplica as defineCorePagedReplica,
  type DefinePagedReplicaOptions,
  defineReplica as defineCoreReplica,
  type DefineReplicaOptions,
  isReplicaSyncKey,
  type ReplicaPagedData,
  type ReplicaResource,
  type ReplicaScope,
  type ReplicaState,
  type ReplicaStorage,
} from 'local-replica';
import {
  createReplicaSlice as createCoreReplicaSlice,
  type CreateReplicaSliceOptions,
  createSWRDriver,
  type SWRLikeMutate,
} from 'local-replica/zustand';
import { useEffect, useRef } from 'react';

import { mutate, useClientDataSWR } from '@/libs/swr';
import { getCacheScope, isScopeTrusted, useCacheScope } from '@/libs/swr/useCacheScope';

import { notifyReplicaDevtools, registerReplicaDevtools } from './devtools';
import { createLiveWrites, type ReplicaLiveOptions, trackReadStarts, withLive } from './live';
import { AppIndexedDBStorage, AppLocalStorage } from './storage';

/**
 * LobeHub wiring of `local-replica`: replicas are partitioned like the SWR
 * cache (`${userId}:${workspaceId}`), persist to IndexedDB by default and
 * fetch through the app's SWR hook (workspace-augmented keys, retry policy).
 */

/**
 * Where a runtime's replicas take their partition and their persistence gates.
 *
 * The main SPA (the default) resolves the scope from the user store: it
 * hydrates the last-known user's partition in parallel with the session check
 * and resets on a scope change, and it persists only once identity resolves.
 *
 * The Workbench runtime never mounts the user store, so it installs its own
 * source at boot (`apps/workbench/src/shell/workbenchReplicaScope.ts`): network
 * only on its public surfaces, and the same hydrate-then-verify contract as the
 * main SPA on the private routes that run its session check.
 */
export interface ReplicaScopeSource {
  /** Whether a persisted projection may be painted before the network answers. */
  canHydrate: () => boolean;
  /** Whether a server answer may be written to the persisted projection. */
  canPersist: () => boolean;
  get: () => string;
  /** React hook form of `get`; must be stable for the runtime's lifetime. */
  use: () => string;
}

/**
 * The scope hook and getters are referenced at call time, not while this module
 * body runs. `@/libs/swr/useCacheScope` imports `@/store/user`, and a user-store
 * slice imports this module — so when `useCacheScope` is the entry of that
 * cycle this module's body executes before `useCacheScope`'s exports are
 * initialized. Referencing them here directly would bake `undefined` into the
 * scope (a resource would then have no `scope.get`); resolving at call time is
 * equivalent because they are stateless delegating functions.
 */
const useAppCacheScope = (): string => useCacheScope();

const appScopeSource: ReplicaScopeSource = {
  canHydrate: () => true,
  canPersist: () => isScopeTrusted(),
  get: () => getCacheScope(),
  use: useAppCacheScope,
};

let scopeSource: ReplicaScopeSource = appScopeSource;

/** Install this runtime's scope source. Call once at boot, before any render. */
export const setReplicaScopeSource = (source: ReplicaScopeSource): void => {
  scopeSource = source;
};

const useSourceScope = (): string => scopeSource.use();

export const cacheScope: ReplicaScope = {
  canHydrate: () => scopeSource.canHydrate(),
  canPersist: () => scopeSource.canPersist(),
  get: () => scopeSource.get(),
  use: useSourceScope,
};

/**
 * The identity half of a cache scope (`${userId}:${workspaceId}`), with the
 * workspace replaced by a marker no workspace id can take.
 */
export const identityScopeOf = (scope: string): string => {
  const separator = scope.indexOf(':');
  return `${separator === -1 ? scope : scope.slice(0, separator)}:*`;
};

/**
 * A scope partitioned by identity only, for data the server owns per user and
 * shares across workspaces (user memories, personal model preferences).
 *
 * Partitioning such a resource per workspace lets a switch hydrate another
 * workspace's older persisted copy, and leaves one `clear()` unable to reach
 * the rows written in the others. The gates still follow the live scope, so an
 * untrusted (identity-unresolved) scope keeps refusing writes.
 */
export const identityOnlyScope: ReplicaScope = {
  canHydrate: () => cacheScope.canHydrate?.() ?? true,
  canPersist: () => cacheScope.canPersist(),
  get: () => identityScopeOf(cacheScope.get()),
  use: () => identityScopeOf(cacheScope.use()),
};

export type ReplicaStorageKind = 'indexedDB' | 'localStorage' | 'memory';

type AppStorageOption<TData> =
  ReplicaStorageKind | ReplicaStorage<TData> | ((namespace: string) => ReplicaStorage<TData>);

const resolveStorage =
  <TData>(storage: AppStorageOption<TData> = 'indexedDB') =>
  (namespace: string): ReplicaStorage<TData> | undefined => {
    if (typeof storage === 'function') return storage(namespace);
    if (typeof storage === 'object') return storage;
    if (storage === 'indexedDB') return new AppIndexedDBStorage<TData>({ namespace });
    if (storage === 'localStorage') return new AppLocalStorage<TData>({ namespace });
    return undefined;
  };

export const defineReplica = <TParams, TData, TFetched = TData>({
  storage,
  ...options
}: Omit<DefineReplicaOptions<TParams, TData, TFetched>, 'storage'> & {
  storage?: AppStorageOption<TData>;
}) =>
  defineCoreReplica<TParams, TData, TFetched>({
    scope: cacheScope,
    ...options,
    storage: resolveStorage(storage),
  });

export const definePagedReplica = <
  TParams,
  TItem,
  TCursor = number,
  TData extends ReplicaPagedData<TItem, TCursor> = ReplicaPagedData<TItem, TCursor>,
>({
  storage,
  ...options
}: Omit<DefinePagedReplicaOptions<TParams, TItem, TCursor>, 'storage'> & {
  storage?: AppStorageOption<TData>;
}) =>
  defineCorePagedReplica<TParams, TItem, TCursor, TData>({
    scope: cacheScope,
    ...options,
    storage: resolveStorage(storage),
  });

// Resolve the SWR bindings per call, not at import: the topic store pulls this
// module in eagerly, and test suites that mock `@/libs/swr` partially must
// still be able to import it.
export const replicaSWRDriver = createSWRDriver({
  // Arguments pass through as given: SWR tells a revalidation from a write by their count.
  mutate: ((...args: unknown[]) =>
    (mutate as (...args: unknown[]) => Promise<unknown>)(...args)) as SWRLikeMutate,
  useSWR: (key, fetcher, config) => useClientDataSWR(key, fetcher, config),
});

/**
 * Revalidate a replica's sync queries (one entry, or all of the active scope)
 * from code that cannot reach the owning store without an import cycle.
 */
export const revalidateReplica = (
  resource: Pick<ReplicaResource<any, any, any>, 'name' | 'scope'>,
  key?: string,
) =>
  replicaSWRDriver.revalidate((queryKey) =>
    isReplicaSyncKey(queryKey, resource.name, { key, scope: resource.scope.get() }),
  );

/**
 * `createReplicaSlice` bound to the app's SWR driver. With `live`, the slice's `useSync` also
 * listens to server push and owns its polling (see {@link ReplicaLiveOptions}); views then call
 * `useSync(params)` without a `refreshInterval`.
 */
export const createReplicaSlice = <TStore, TParams, TData, TFetched = TData>(
  resource: ReplicaResource<TParams, TData, TFetched>,
  {
    live,
    ...options
  }: Omit<CreateReplicaSliceOptions<TStore, TParams, TData, TFetched>, 'driver'> & {
    live?: ReplicaLiveOptions<TParams, TData>;
  },
) => {
  const { get, set, stateKey, view } = options;
  const writes = live ? createLiveWrites() : undefined;
  const fetcher = options.fetcher ?? resource.fetcher;
  const slotOf = (scope: string, key: string) => `${scope}\u0000${key}`;
  const readStarts =
    live && fetcher
      ? trackReadStarts(fetcher, (params: TParams) =>
          slotOf(resource.scope.get(), resource.key(params)),
        )
      : undefined;
  const core = createCoreReplicaSlice(resource, {
    driver: replicaSWRDriver,
    ...options,
    ...(readStarts && { fetcher: readStarts.fetcher }),
    set: (partial, replace, action) => {
      set(partial, replace, action);
      notifyReplicaDevtools();
      writes?.notify();
    },
  });
  const slice =
    live && writes
      ? withLive(core, {
          confirmedAt: (key) => {
            const replica = (get() as Record<string, ReplicaState<TData> | undefined>)[
              stateKey as string
            ];
            // Storage-hydrated or seeded copies were never confirmed in this session.
            if (replica?.entries[key]?.source !== 'server') return;
            return readStarts?.startedAt(slotOf(resource.scope.get(), key));
          },
          readingSince: (key) => readStarts?.readingSince(slotOf(resource.scope.get(), key)),
          get,
          live,
          resource,
          view,
          writes,
        })
      : core;

  registerReplicaDevtools(resource, { get, slice, stateKey, view });

  const useSync: typeof slice.useSync = (params, syncOptions) => {
    const sync = slice.useSync(params, syncOptions);
    const enabled = syncOptions?.enabled !== false;
    const dedupingInterval = syncOptions?.dedupingInterval ?? 0;
    const key = enabled && params ? resource.key(params) : undefined;
    const query = enabled && params ? resource.query(params) : undefined;

    const replicaState =
      dedupingInterval && key !== undefined && query !== undefined
        ? (get() as Record<string, ReplicaState<TData> | undefined>)[stateKey as string]
        : undefined;
    const entry = key !== undefined ? replicaState?.entries[key] : undefined;
    const hasQueryMismatch = entry !== undefined && entry.query !== query;

    // Only touch `sync.isValidating` on a shared-slot query mismatch: SWR tracks
    // property reads on its return object, so reading it unconditionally would
    // subscribe every caller to validation re-renders.
    const isValidatingRef = useRef(false);
    isValidatingRef.current = hasQueryMismatch ? sync.isValidating : false;
    const revalidateRef = useRef(sync.revalidate);
    revalidateRef.current = sync.revalidate;

    useEffect(() => {
      if (!dedupingInterval || key === undefined || query === undefined) return;
      const currentState = (get() as Record<string, ReplicaState<TData> | undefined>)[
        stateKey as string
      ];
      const currentEntry = currentState?.entries[key];
      // Shared-slot replicas map multiple filter queries (`query`) onto one
      // store entry (`key`), while SWR dedupes by full params. Switching A -> B
      // -> A inside `dedupingInterval` leaves the slot on B because SWR skips
      // both `fetcher` and `onSuccess` for A. Force a revalidation whenever the
      // slot holds another query and SWR did not already start a request.
      // `slice.useSync` runs `ensureScope(scope)` in `useLayoutEffect` before
      // this effect, so stale-scope entries are already cleared here.
      if (currentEntry !== undefined && currentEntry.query !== query && !isValidatingRef.current) {
        void revalidateRef.current();
      }
    }, [dedupingInterval, key, query]);

    return sync;
  };

  return {
    ...slice,
    useSync,
  } as WithLiveSyncOptions<typeof core>;
};

/**
 * A live slice's `useSync` also takes `live: false`: a caller that only shows the value reads it
 * without polling or holding a stream open.
 */
type WithLiveSyncOptions<TSlice> = TSlice extends {
  useSync: (params: infer TParams, options?: infer TOptions) => infer TResult;
}
  ? Omit<TSlice, 'useSync'> & {
      useSync: (params: TParams, options?: TOptions & { live?: boolean }) => TResult;
    }
  : TSlice;

export type { ReplicaLiveOptions } from './live';
export { AppIndexedDBStorage, AppLocalStorage } from './storage';
export * from 'local-replica';
export {
  recordLens,
  type ReplicaLens,
  type ReplicaSyncResult,
  splitPagedLens,
} from 'local-replica/zustand';
