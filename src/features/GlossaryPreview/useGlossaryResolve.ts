import type { MessageGlossaryRef, ResolvedUserMemoryEntityMatch } from '@lobechat/types';
import { useEffect, useState } from 'react';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { messageService } from '@/services/message';
import { memoryEntityService } from '@/services/userMemory/entity';

import {
  fromMessageGlossaryRef,
  isGlossaryRefStale,
  isSameGlossaryRefSnapshot,
  toMessageGlossaryRef,
} from './metadataSnapshot';

export const MAX_RESOLVE_BATCH_SIZE = 200;

export const normalizeGlossaryKey = (term: string) =>
  term.trim().replaceAll(/\s+/g, ' ').toLowerCase();

interface BatchBucket {
  names: Map<string, string>;
  publicOnly: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

interface PendingPersist {
  refs: Record<string, MessageGlossaryRef>;
  timer: ReturnType<typeof setTimeout> | null;
}

const cache = new Map<string, ResolvedUserMemoryEntityMatch>();
const listeners = new Map<string, Set<() => void>>();
const pendingBuckets = new Map<string, BatchBucket>();
const pendingPersists = new Map<string, PendingPersist>();
const persistedByMessage = new Map<string, Map<string, string>>();
let cacheVersion = 0;

const cacheKeyOf = (scope: string, publicOnly: boolean, normalized: string) =>
  `${scope}:${publicOnly ? 'pub' : 'all'}:${normalized}`;

const notifyKey = (key: string) => {
  const subs = listeners.get(key);
  if (!subs) return;
  for (const listener of subs) listener();
};

const flushPersistMessage = async (messageId: string) => {
  const entry = pendingPersists.get(messageId);
  if (!entry) return;
  pendingPersists.delete(messageId);
  if (Object.keys(entry.refs).length === 0) return;

  try {
    await messageService.updateMessageMetadata(messageId, { glossaryRefs: entry.refs });
  } catch {
    // Non-blocking: visitors or read-only views cannot persist metadata and still render fine.
  }
};

export const schedulePersistMessageGlossaryRef = (
  messageId: string,
  match: ResolvedUserMemoryEntityMatch,
) => {
  const ref = toMessageGlossaryRef(match);
  const fingerprint = JSON.stringify({ entities: ref.entities, status: ref.status });

  let seen = persistedByMessage.get(messageId);
  if (!seen) {
    seen = new Map();
    persistedByMessage.set(messageId, seen);
  }
  if (seen.get(ref.normalized) === fingerprint) return;
  seen.set(ref.normalized, fingerprint);

  let pending = pendingPersists.get(messageId);
  if (!pending) {
    pending = { refs: {}, timer: null };
    pendingPersists.set(messageId, pending);
  }
  pending.refs[ref.normalized] = ref;

  if (!pending.timer) {
    pending.timer = setTimeout(() => {
      void flushPersistMessage(messageId);
    }, 80);
  }
};

const flushBucket = async (bucketKey: string, scope: string) => {
  const bucket = pendingBuckets.get(bucketKey);
  if (!bucket) return;
  pendingBuckets.delete(bucketKey);

  const requestVersion = cacheVersion;
  const entries = [...bucket.names.entries()];
  if (entries.length === 0) return;

  for (let i = 0; i < entries.length; i += MAX_RESOLVE_BATCH_SIZE) {
    const chunk = entries.slice(i, i + MAX_RESOLVE_BATCH_SIZE);
    try {
      const results = await memoryEntityService.resolveNames({
        names: chunk.map(([, raw]) => raw),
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
  }
};

export const enqueueGlossaryLookup = (
  scope: string,
  term: string,
  publicOnly = false,
  force = false,
) => {
  const normalized = normalizeGlossaryKey(term);
  if (!normalized) return;

  const fullKey = cacheKeyOf(scope, publicOnly, normalized);
  if (!force && cache.has(fullKey)) return;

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

export const canPersistGlossaryMatch = (
  match: ResolvedUserMemoryEntityMatch,
  isSharedAudience: boolean,
): boolean => {
  if (!isSharedAudience) return true;
  // In shared workspace conversations, only persist snapshots backed solely by public workspace entities:
  // never leak private/personal entities into shared message metadata, and never cache one viewer's `not_found`
  // over another viewer's private glossary.
  return (
    match.entities.length > 0 && match.entities.every((entity) => entity.visibility === 'public')
  );
};

export const isUsableInitialGlossaryRef = (
  initialRef: MessageGlossaryRef | undefined,
  options: { cacheVersion: number; publicOnly: boolean },
): boolean => {
  if (!initialRef || options.cacheVersion !== 0) return false;
  if (options.publicOnly && initialRef.entities.some((entity) => entity.visibility !== 'public')) {
    return false;
  }
  return true;
};

/** Expose current cache invalidation generation for tests and reactive lookup dependencies. */
export const getGlossaryCacheVersion = () => cacheVersion;

/** Clear resolved term cache (e.g. after creating or verifying a term from a preview card). */
export const invalidateGlossaryResolveCache = () => {
  cacheVersion += 1;
  cache.clear();
  persistedByMessage.clear();
  for (const subs of listeners.values()) {
    for (const listener of subs) listener();
  }
};

export interface UseGlossaryResolveOptions {
  /** Persisted snapshot from `message.metadata.glossaryRefs[normalized]`. */
  initialRef?: MessageGlossaryRef;
  /** Message id to lazily backfill resolved refs into `message.metadata.glossaryRefs`. */
  messageId?: string;
  publicOnly?: boolean;
  /** When true (e.g. popover opened), stale persisted refs silently revalidate once. */
  revalidate?: boolean;
}

export const useGlossaryResolve = (
  term: string,
  options?: UseGlossaryResolveOptions,
): {
  isLoading: boolean;
  match: ResolvedUserMemoryEntityMatch | undefined;
} => {
  const activeWorkspaceId = useActiveWorkspaceId();
  const workspaceId = activeWorkspaceId ?? 'personal';
  const publicOnly = Boolean(options?.publicOnly);
  const isSharedAudience = Boolean(activeWorkspaceId) || publicOnly;
  const initialRef = options?.initialRef;
  const messageId = options?.messageId;
  const revalidate = Boolean(options?.revalidate);
  const normalized = normalizeGlossaryKey(term);
  const fullKey = cacheKeyOf(workspaceId, publicOnly, normalized);

  const [, setTick] = useState(0);
  const version = cacheVersion;
  const cachedMatch = normalized ? cache.get(fullKey) : undefined;
  const hasUsableInitial = isUsableInitialGlossaryRef(initialRef, {
    cacheVersion: version,
    publicOnly,
  });

  useEffect(() => {
    if (!normalized) return;

    let subs = listeners.get(fullKey);
    if (!subs) {
      subs = new Set();
      listeners.set(fullKey, subs);
    }
    const rerender = () => setTick((n) => n + 1);
    subs.add(rerender);

    // Avoid network lookup when the message already carries a fresh persisted snapshot.
    if (!hasUsableInitial) {
      enqueueGlossaryLookup(workspaceId, term, publicOnly);
    } else if (revalidate && initialRef && isGlossaryRefStale(initialRef)) {
      enqueueGlossaryLookup(workspaceId, term, publicOnly, true);
    }

    return () => {
      subs?.delete(rerender);
      if (subs?.size === 0) listeners.delete(fullKey);
    };
  }, [
    fullKey,
    hasUsableInitial,
    initialRef,
    normalized,
    publicOnly,
    revalidate,
    term,
    version,
    workspaceId,
  ]);

  // Persist freshly resolved results into `message.metadata.glossaryRefs` so future loads skip parsing.
  useEffect(() => {
    if (!messageId || !cachedMatch) return;
    if (!canPersistGlossaryMatch(cachedMatch, isSharedAudience)) return;
    if (!isSameGlossaryRefSnapshot(initialRef, cachedMatch)) {
      schedulePersistMessageGlossaryRef(messageId, cachedMatch);
    }
  }, [cachedMatch, initialRef, isSharedAudience, messageId]);

  const match =
    cachedMatch ??
    (hasUsableInitial && initialRef ? fromMessageGlossaryRef(initialRef) : undefined);

  return {
    isLoading: Boolean(normalized) && !match,
    match,
  };
};
