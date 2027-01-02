import type { ResolvedUserMemoryEntityMatch } from '@lobechat/types';
import { useEffect, useState } from 'react';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { memoryEntityService } from '@/services/userMemory/entity';

const normalizeKey = (term: string) => term.trim().replaceAll(/\s+/g, ' ').toLowerCase();

interface BatchBucket {
  names: Map<string, string>;
  publicOnly: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const cache = new Map<string, ResolvedUserMemoryEntityMatch>();
const listeners = new Map<string, Set<() => void>>();
const pendingBuckets = new Map<string, BatchBucket>();
let cacheVersion = 0;

const cacheKeyOf = (scope: string, publicOnly: boolean, normalized: string) =>
  `${scope}:${publicOnly ? 'pub' : 'all'}:${normalized}`;

const notifyKey = (key: string) => {
  const subs = listeners.get(key);
  if (!subs) return;
  for (const listener of subs) listener();
};

const flushBucket = async (bucketKey: string, scope: string) => {
  const bucket = pendingBuckets.get(bucketKey);
  if (!bucket) return;
  pendingBuckets.delete(bucketKey);

  const requestVersion = cacheVersion;
  const entries = [...bucket.names.entries()];
  if (entries.length === 0) return;

  try {
    const results = await memoryEntityService.resolveNames({
      names: entries.map(([, raw]) => raw),
      publicOnly: bucket.publicOnly || undefined,
    });

    if (requestVersion !== cacheVersion) return;

    for (const match of results) {
      const key = cacheKeyOf(scope, bucket.publicOnly, match.normalized);
      cache.set(key, match);
      notifyKey(key);
    }
  } catch {
    // Keep silent on transient lookup errors; chips remain readable as plain text.
  }
};

export const enqueueGlossaryLookup = (scope: string, term: string, publicOnly = false) => {
  const normalized = normalizeKey(term);
  if (!normalized) return;

  const fullKey = cacheKeyOf(scope, publicOnly, normalized);
  if (cache.has(fullKey)) return;

  const bucketKey = `${scope}:${publicOnly ? 'pub' : 'all'}`;
  let bucket = pendingBuckets.get(bucketKey);
  if (!bucket) {
    bucket = { names: new Map(), publicOnly, timer: null };
    pendingBuckets.set(bucketKey, bucket);
  }
  bucket.names.set(normalized, term);

  if (!bucket.timer) {
    bucket.timer = setTimeout(() => {
      void flushBucket(bucketKey, scope);
    }, 16);
  }
};

/** Clear resolved term cache (e.g. after creating or verifying a term from a preview card). */
export const invalidateGlossaryResolveCache = () => {
  cacheVersion += 1;
  cache.clear();
  for (const subs of listeners.values()) {
    for (const listener of subs) listener();
  }
};

export const useGlossaryResolve = (
  term: string,
  options?: { publicOnly?: boolean },
): {
  isLoading: boolean;
  match: ResolvedUserMemoryEntityMatch | undefined;
} => {
  const workspaceId = useActiveWorkspaceId() ?? 'personal';
  const publicOnly = Boolean(options?.publicOnly);
  const normalized = normalizeKey(term);
  const fullKey = cacheKeyOf(workspaceId, publicOnly, normalized);

  const [, setTick] = useState(0);

  useEffect(() => {
    if (!normalized) return;

    let subs = listeners.get(fullKey);
    if (!subs) {
      subs = new Set();
      listeners.set(fullKey, subs);
    }
    const rerender = () => setTick((n) => n + 1);
    subs.add(rerender);

    enqueueGlossaryLookup(workspaceId, term, publicOnly);

    return () => {
      subs?.delete(rerender);
      if (subs?.size === 0) listeners.delete(fullKey);
    };
  }, [fullKey, normalized, publicOnly, term, workspaceId]);

  const match = normalized ? cache.get(fullKey) : undefined;
  return {
    isLoading: Boolean(normalized) && !match,
    match,
  };
};
