import type { ContextReplaySnapshot } from '@lobechat/types';

import { getRedisConfig } from '@/envs/redis';
import { RedisKeys } from '@/server/modules/Redis';
import { timeCpu } from '@/server/utils/agentLoopObservation';

import { getRedisServiceClient } from './client';
import { createValidatedCache, StringLru } from './validatedCache';

// Its own scope, so only this store's failures open its circuit. Under the shared agentRun
// circuit any failed run-lease or task-delivery command would blind this store for the cooldown,
// and a step without its snapshots re-anchors every replayed context block and loses the whole
// provider prompt cache. Its own outage still fails fast like every send-path domain.
const getClient = () => getRedisServiceClient('contextReplay');

// Matches the longest provider prompt-cache window; past it a replayed prefix no longer saves anything.
export const CONTEXT_REPLAY_TTL_SECONDS = 60 * 60;
const TTL_MS = CONTEXT_REPLAY_TTL_SECONDS * 1000;
/** Snapshots run up to ~500 KB, so both process stores are bounded by serialized length. */
const MEMORY_MAX_CHARS = 32 * 1024 * 1024;

/**
 * Snapshots this process wrote or read, validated against Redis by content hash. Every agent
 * step reads the snapshot of each message in its history, and the inline step loop runs many
 * steps of an operation in one process, so without it each step re-downloaded every earlier
 * snapshot (one sampled read was ~24 MB). A copy is served for 10 minutes after Redis last
 * confirmed it, well inside the key's TTL; then the next read confirms it again and renews the
 * key, without re-sending an unchanged snapshot.
 */
const confirmed = createValidatedCache({
  maxChars: MEMORY_MAX_CHARS,
  renewTtlSeconds: CONTEXT_REPLAY_TTL_SECONDS,
  revalidateAfterMs: 10 * 60 * 1000,
});

interface FallbackEntry {
  /** Last commit or read; one TTL after it the entry is dropped, like an unread Redis key. */
  renewedAt: number;
  value: string;
}

/**
 * Snapshots committed while Redis could not be reached: the whole store in a deployment without
 * Redis, and the only copy of an outage commit until Redis is back. Never consulted while a
 * Redis read succeeds, since another worker may have committed a different snapshot there.
 */
const fallback = new StringLru<FallbackEntry>(MEMORY_MAX_CHARS);

/**
 * Records what Redis now holds for `key`. Any outage copy of it is dropped: Redis holds the key
 * again, so that copy is no longer the only one and must not outlive this one in a later outage.
 */
const confirmWrite = (key: string, value: string, writtenAt: number) => {
  confirmed.remember(key, value, writtenAt);
  fallback.delete(key);
};

const keyOf = (userId: string, messageId: string) =>
  RedisKeys.contextReplay.snapshot(userId, messageId);

const parse = (value: string | null | undefined) =>
  value == null ? undefined : (JSON.parse(value) as ContextReplaySnapshot);

const recallFallback = (key: string) => {
  const entry = fallback.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.renewedAt >= TTL_MS) {
    fallback.delete(key);
    return undefined;
  }
  // A read renews the fallback copy, the way a Redis read renews the key.
  entry.renewedAt = Date.now();
  return entry.value;
};

/**
 * Snapshots readable without Redis: confirmed copies whose key Redis is still keeping, then
 * fallback copies. A confirmed copy wins because a fallback copy is only written while none
 * exists, so a later confirmed copy reflects what Redis kept after the outage. It is not renewed
 * here: its key may expire and be replaced during the next outage.
 */
const recallLocal = (userId: string, ids: string[]): Record<string, ContextReplaySnapshot> =>
  Object.fromEntries(
    ids.flatMap((id) => {
      const key = keyOf(userId, id);
      const value = confirmed.peek(key, TTL_MS) ?? recallFallback(key);
      return value === undefined ? [] : [[id, parse(value)!]];
    }),
  );

// Falling back costs the whole prompt cache: without its parent snapshot the next step rebuilds
// the context with a different layout. Another serverless instance's memory never has it.
const withOneRetry = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch {
    return run();
  }
};

const commitToFallback = (key: string, committed: ContextReplaySnapshot) => {
  const existing = confirmed.peek(key, TTL_MS) ?? recallFallback(key);
  if (existing !== undefined) return parse(existing)!;
  fallback.set(key, { renewedAt: Date.now(), value: JSON.stringify(committed) });
  return committed;
};

export const contextReplay = {
  /** Forget what an invocation committed, because its sources were changed or revoked. */
  async discard(userId: string, messageId: string) {
    const key = keyOf(userId, messageId);
    confirmed.forget(key);
    fallback.delete(key);
    const redis = await getClient();
    if (!redis) return;
    try {
      await withOneRetry(() => redis.del(key));
    } catch (error) {
      console.warn('[contextReplay] could not discard a snapshot:', error);
    }
  },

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
    if (!redis) return commitToFallback(key, committed);
    try {
      const value = JSON.stringify(committed);
      return await withOneRetry(async () => {
        const writtenAt = Date.now();
        if ((await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS, nx: true })) === 'OK') {
          confirmWrite(key, value, writtenAt);
          return committed;
        }
        // Another worker wrote it, and any copy held here, including one committed during an
        // earlier outage, may differ from it; the next read downloads and confirms the stored one.
        confirmed.forget(key);
        fallback.delete(key);
        const existing = parse(await redis.get(key));
        if (existing) return existing;
        await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS });
        confirmWrite(key, value, writtenAt);
        return committed;
      });
    } catch (error) {
      console.warn('[contextReplay] commit fell back to process memory:', error);
      return commitToFallback(key, committed);
    }
  },

  /**
   * Overwrites snapshots that are still stored with a smaller equivalent. Best effort: one that
   * could not be written is read back unchanged next time. An expired one is not brought back.
   */
  async replace(userId: string, snapshots: ContextReplaySnapshot[]): Promise<void> {
    const redis = await getClient();
    await Promise.all(
      snapshots.map(async (snapshot) => {
        const key = keyOf(userId, snapshot.invocationId);
        const value = JSON.stringify(snapshot);
        if (!redis) {
          if (recallFallback(key) !== undefined)
            fallback.set(key, { renewedAt: Date.now(), value });
          return;
        }
        try {
          const writtenAt = Date.now();
          const result = await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS, xx: true });
          if (result === 'OK') confirmWrite(key, value, writtenAt);
        } catch (error) {
          console.warn('[contextReplay] could not store a shortened snapshot:', error);
        }
      }),
    );
  },

  async getMany(
    userId: string,
    messageIds: string[],
  ): Promise<{ snapshots: Record<string, ContextReplaySnapshot>; storeFailed: boolean }> {
    const ids = [...new Set(messageIds)];
    if (!ids.length) return { snapshots: {}, storeFailed: false };
    const redis = await getClient();
    if (redis) {
      try {
        const values = await withOneRetry(() =>
          confirmed.read(
            redis,
            ids.map((id) => keyOf(userId, id)),
          ),
        );
        // Redis holds these keys again, so an outage copy of them is no longer the only one and
        // must not outlive the confirmed copy in a later outage.
        for (const key of values.keys()) fallback.delete(key);
        // Parsed apart from the read, so a step tells a slow Redis from a slow parse.
        const snapshots = timeCpu('contextReplay.parse', () =>
          Object.fromEntries(
            ids.flatMap((id) => {
              const value = values.get(keyOf(userId, id));
              return value === undefined ? [] : [[id, parse(value)!]];
            }),
          ),
        );
        return { snapshots, storeFailed: false };
      } catch (error) {
        console.warn('[contextReplay] read fell back to process memory:', error);
        return { snapshots: recallLocal(userId, ids), storeFailed: true };
      }
    }
    // An enabled Redis that cannot be reached is a store failure too, not a Redis-less deployment.
    return { snapshots: recallLocal(userId, ids), storeFailed: getRedisConfig().enabled };
  },
};
