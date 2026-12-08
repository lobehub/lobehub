import { createHash } from 'node:crypto';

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
const TTL_MS = CONTEXT_REPLAY_TTL_SECONDS * 1000;
/** A cached snapshot read again this long after its last confirmed write or renewal renews its key. */
const RENEW_AFTER_MS = 10 * 60 * 1000;
/**
 * Snapshots run up to ~500 KB, so the cache is bounded by serialized length, not entry count.
 * Counted in UTF-16 code units (`String.length`), so the heap cost stays under 64 MB even when
 * every snapshot is CJK text.
 */
const MEMORY_MAX_CHARS = 32 * 1024 * 1024;

interface MemoryEntry {
  /**
   * Whether Redis confirmed this value with a full TTL at `renewedAt`. Only confirmed entries are
   * served while Redis is reachable; an unconfirmed one is the fallback copy of a commit or read
   * that could not reach Redis, and Redis is read again for it once it recovers.
   */
  confirmed: boolean;
  /**
   * Confirmed: when this process last saw the Redis key hold this value with a full TTL (its own
   * write or a renewal Redis confirmed). Unconfirmed: the last fallback read. Past one TTL the entry
   * is dropped.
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
 * Once the Redis key is gone, another worker can commit a different snapshot under the same
 * message id, so while Redis is reachable only values whose key is known to hold a full TTL are
 * served: this process's own write, or a download whose renewal succeeded. Such an entry is served
 * until that TTL would end; nothing done during an outage extends it.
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

const sha1 = (value: string) => createHash('sha1').update(value).digest('hex');

/**
 * Renews each key only while it still holds the value this process has, compared by a SHA-1
 * Redis computes, so a key evicted early and recreated with another worker's snapshot is not
 * mistaken for this copy. `EXPIRE` alone confirms only that some value exists. Returns per key
 * 1 (renewed), 0 (gone), or -1 (holds another value).
 * KEYS: snapshot keys. ARGV[1]: TTL seconds; ARGV[i + 1]: SHA-1 of the value expected in KEYS[i].
 */
const RENEW_IF_SAME_SCRIPT = `local result = {}
for i, key in ipairs(KEYS) do
  local value = redis.call('GET', key)
  if not value then
    result[i] = 0
  elseif redis.sha1hex(value) ~= ARGV[i + 1] then
    result[i] = -1
  else
    redis.call('EXPIRE', key, ARGV[1])
    result[i] = 1
  end
end
return result`;

const remember = (key: string, value: string, confirmed: boolean, renewedAt = Date.now()) => {
  forget(key);
  memory.set(key, { confirmed, renewedAt, value });
  memoryChars += value.length;
  while (memoryChars > MEMORY_MAX_CHARS && memory.size > 1) forget(memory.keys().next().value!);
};

const recall = (key: string) => {
  const entry = memory.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.renewedAt >= TTL_MS) {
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
      // A fallback read renews only its own fallback copy, the way `getMany` renews the Redis key.
      // A confirmed entry stays bound to the TTL Redis confirmed: its key may expire and be
      // replaced during the outage.
      if (!entry.confirmed) entry.renewedAt = Date.now();
      return [[id, parse(entry.value)!]];
    }),
  );

const commitToMemory = (key: string, committed: ContextReplaySnapshot) => {
  const existing = recall(key);
  if (existing) return parse(existing.value)!;
  remember(key, JSON.stringify(committed), false);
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
        // Stamped before sending, so the entry never outlives the TTL Redis starts counting later.
        const writtenAt = Date.now();
        if ((await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS, nx: true })) === 'OK') {
          remember(key, value, true, writtenAt);
          return committed;
        }
        // Another worker wrote it, with an unknown TTL left: not cached until a read renews it, and
        // any copy held here may predate it.
        forget(key);
        const existing = parse(await redis.get(key));
        if (existing) return existing;
        await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS });
        remember(key, value, true, writtenAt);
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
      /**
       * The value each renewal verifies, captured now: a concurrent commit, read or LRU eviction
       * can drop the cache entry while this read awaits Redis. Downloads are cached only once
       * their renewal confirms them.
       */
      const held = new Map<string, string>();
      for (const id of ids) {
        const entry = recall(keyOf(userId, id));
        if (!entry?.confirmed) {
          missing.push(id);
          continue;
        }
        snapshots[id] = parse(entry.value)!;
        if (Date.now() - entry.renewedAt < RENEW_AFTER_MS) continue;
        held.set(id, entry.value);
        renew.push(id);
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
            held.set(id, value);
            renew.push(id);
          });
        }
      } catch (error) {
        console.warn('[contextReplay] read fell back to process memory:', error);
        // Fallback copies committed during an outage are the only replay copy this step has.
        return { snapshots: { ...recallMany(userId, missing), ...snapshots }, storeFailed: true };
      }
      if (renew.length) {
        const keys = renew.map((id) => keyOf(userId, id));
        const values = renew.map((id) => held.get(id)!);
        // Stamped before sending, so the entry never outlives the TTL Redis starts counting later.
        const sentAt = Date.now();
        const results = await redis
          .eval<number[]>(
            RENEW_IF_SAME_SCRIPT,
            keys.length,
            ...keys,
            CONTEXT_REPLAY_TTL_SECONDS,
            ...values.map(sha1),
          )
          .catch(async (error) => {
            // Without the script, keep the keys alive as before but confirm nothing: cached entries
            // stay valid until their own TTL ends, and downloads are read again next time.
            console.warn('[contextReplay] verified renewal failed:', error);
            const pipeline = redis.pipeline();
            for (const key of keys) pipeline.expire(key, CONTEXT_REPLAY_TTL_SECONDS);
            await pipeline.exec().catch(() => undefined);
            return null;
          });
        if (results)
          renew.forEach((id, index) => {
            const key = keys[index];
            if (results[index] === 1) {
              remember(key, values[index], true, sentAt);
              return;
            }
            // The key is gone or holds another worker's snapshot: neither keep nor serve this copy.
            forget(key);
            delete snapshots[id];
          });
      }
      return { snapshots, storeFailed: false };
    }
    // An enabled Redis that cannot be reached is a store failure too, not a Redis-less deployment.
    return { snapshots: recallMany(userId, ids), storeFailed: getRedisConfig().enabled };
  },
};
