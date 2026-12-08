import type { ContextReplaySnapshot } from '@lobechat/types';

import { getRedisConfig } from '@/envs/redis';
import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

// Its own scope, so only this store's failures open its circuit. Under the shared agentRun
// circuit any failed run-lease or task-delivery command would blind this store for the cooldown,
// and a step without its snapshots re-anchors every replayed context block and loses the whole
// provider prompt cache. Its own outage still fails fast like every send-path domain.
const getClient = () => getRedisServiceClient('contextReplay');

// Matches the longest provider prompt-cache window; past it a replayed prefix no longer saves anything.
export const CONTEXT_REPLAY_TTL_SECONDS = 60 * 60;
/** A cached snapshot read again after this long renews its Redis expiry, well inside the TTL. */
const RENEW_AFTER_MS = 10 * 60 * 1000;
/**
 * Snapshots run up to ~500 KB, so the cache is bounded by serialized length, not entry count.
 * Counted in UTF-16 code units (`String.length`), so the heap cost stays under 64 MB even when
 * every snapshot is CJK text.
 */
const MEMORY_MAX_CHARS = 32 * 1024 * 1024;

interface MemoryEntry {
  expiresAt: number;
  /**
   * When this process last wrote or renewed the Redis key. Stamped when the renewal is sent; a
   * renewal that fails is retried only ten minutes later, still well inside the TTL.
   */
  renewedAt: number;
  /** Serialized snapshot: every read parses a fresh object no caller can mutate for another. */
  value: string;
}

/**
 * Process-local copy of the snapshots this instance has written or read. Snapshots are
 * write-once (`SET NX`), so a cached value is exactly what Redis holds. Every agent step reads
 * the snapshot of each message in its history, and the inline step loop runs many steps of an
 * operation in one process, so without it each step re-downloaded every earlier snapshot
 * (one sampled read was ~24 MB). It is also the fallback store while Redis is unavailable.
 *
 * A cached snapshot can outlive its Redis key when Redis evicts it or a renewal fails. This process
 * then keeps replaying it while other instances rebuild the context: a prompt-cache miss there,
 * never wrong data.
 */
const memory = new Map<string, MemoryEntry>();
let memoryChars = 0;

const keyOf = (userId: string, messageId: string) =>
  RedisKeys.contextReplay.snapshot(userId, messageId);

const forget = (key: string) => {
  const entry = memory.get(key);
  if (!entry) return;
  memory.delete(key);
  memoryChars -= entry.value.length;
};

const remember = (key: string, value: string, renewedAt = Date.now()) => {
  forget(key);
  memory.set(key, { expiresAt: Date.now() + CONTEXT_REPLAY_TTL_SECONDS * 1000, renewedAt, value });
  memoryChars += value.length;
  while (memoryChars > MEMORY_MAX_CHARS && memory.size > 1) forget(memory.keys().next().value!);
};

const recall = (key: string) => {
  const entry = memory.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    forget(key);
    return undefined;
  }
  // Touch for LRU recency.
  memory.delete(key);
  memory.set(key, entry);
  return entry;
};

const parse = (value: string | null) =>
  value === null ? undefined : (JSON.parse(value) as ContextReplaySnapshot);

// Falling back costs the whole prompt cache: without its parent snapshot the next step rebuilds
// the context with a different layout. Another serverless instance's memory never has it.
const withOneRetry = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch {
    return run();
  }
};

const recallMany = (userId: string, ids: string[]): Record<string, ContextReplaySnapshot> =>
  Object.fromEntries(
    ids.flatMap((id) => {
      const entry = recall(keyOf(userId, id));
      if (!entry) return [];
      // Without Redis, a read renews the snapshot here the way `getMany` renews the Redis key.
      entry.expiresAt = Date.now() + CONTEXT_REPLAY_TTL_SECONDS * 1000;
      return [[id, parse(entry.value)!]];
    }),
  );

const commitToMemory = (key: string, committed: ContextReplaySnapshot) => {
  const existing = recall(key);
  if (existing) return parse(existing.value)!;
  remember(key, JSON.stringify(committed));
  return committed;
};

export const contextReplay = {
  async commit(
    userId: string,
    snapshot: ContextReplaySnapshot,
    messageId = snapshot.invocationId,
  ): Promise<ContextReplaySnapshot> {
    if (snapshot.invocationId !== messageId)
      throw new Error('Context snapshot belongs to another invocation');
    const key = keyOf(userId, messageId);
    const committed = { ...snapshot, createdBy: userId };
    const redis = await getClient();
    if (!redis) return commitToMemory(key, committed);
    try {
      const value = JSON.stringify(committed);
      return await withOneRetry(async () => {
        if ((await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS, nx: true })) === 'OK') {
          remember(key, value);
          return committed;
        }
        const existingValue = await redis.get(key);
        const existing = parse(existingValue);
        if (existing) {
          remember(key, existingValue!);
          return existing;
        }
        await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS });
        remember(key, value);
        return committed;
      });
    } catch (error) {
      console.warn('[contextReplay] commit fell back to process memory:', error);
      return commitToMemory(key, committed);
    }
  },

  async getMany(
    userId: string,
    messageIds: string[],
  ): Promise<{ snapshots: Record<string, ContextReplaySnapshot>; storeFailed: boolean }> {
    const ids = [...new Set(messageIds)];
    if (!ids.length) return { snapshots: {}, storeFailed: false };
    const redis = await getClient();
    if (redis) {
      const snapshots: Record<string, ContextReplaySnapshot> = {};
      const missing: string[] = [];
      const renew: string[] = [];
      for (const id of ids) {
        const key = keyOf(userId, id);
        const entry = recall(key);
        if (!entry) {
          missing.push(id);
          continue;
        }
        snapshots[id] = parse(entry.value)!;
        if (Date.now() - entry.renewedAt >= RENEW_AFTER_MS) {
          renew.push(key);
          remember(key, entry.value);
        }
      }
      try {
        if (missing.length) {
          const values = await withOneRetry(() =>
            redis.mget(...missing.map((id) => keyOf(userId, id))),
          );
          missing.forEach((id, index) => {
            const value = values[index] ?? null;
            if (value === null) return;
            snapshots[id] = parse(value)!;
            remember(keyOf(userId, id), value);
            renew.push(keyOf(userId, id));
          });
        }
      } catch (error) {
        console.warn('[contextReplay] read fell back to process memory:', error);
        return { snapshots, storeFailed: true };
      }
      if (renew.length) {
        const pipeline = redis.pipeline();
        for (const key of renew) pipeline.expire(key, CONTEXT_REPLAY_TTL_SECONDS);
        await pipeline.exec().catch(() => undefined);
      }
      return { snapshots, storeFailed: false };
    }
    // An enabled Redis that cannot be reached is a store failure too, not a Redis-less deployment.
    return { snapshots: recallMany(userId, ids), storeFailed: getRedisConfig().enabled };
  },
};
