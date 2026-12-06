import type { ContextReplaySnapshot } from '@lobechat/types';

import { getRedisConfig } from '@/envs/redis';
import { RedisKeys } from '@/server/modules/Redis';

import { getPatientRedisServiceClient } from './client';

// Not the send-path client: its circuit opens on any failed agentRun command (run slots, run
// context, task delivery) and then returns null for 30s, which would serve this store from an
// empty process memory. A step without its snapshots re-anchors every replayed context block
// and loses the whole provider prompt cache, so a slower read beats a silent fallback.
const getClient = () => getPatientRedisServiceClient('agentRun');

// Matches the longest provider prompt-cache window; past it a replayed prefix no longer saves anything.
export const CONTEXT_REPLAY_TTL_SECONDS = 60 * 60;
const MEMORY_LIMIT = 1000;

const memory = new Map<string, { expiresAt: number; snapshot: ContextReplaySnapshot }>();

const keyOf = (userId: string, messageId: string) =>
  RedisKeys.agentRun.contextReplay(userId, messageId);

const remember = (key: string, snapshot: ContextReplaySnapshot) => {
  memory.delete(key);
  memory.set(key, { expiresAt: Date.now() + CONTEXT_REPLAY_TTL_SECONDS * 1000, snapshot });
  while (memory.size > MEMORY_LIMIT) memory.delete(memory.keys().next().value!);
};

const recall = (key: string) => {
  const entry = memory.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    memory.delete(key);
    return undefined;
  }
  remember(key, entry.snapshot);
  return entry.snapshot;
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
      const snapshot = recall(keyOf(userId, id));
      return snapshot ? [[id, snapshot]] : [];
    }),
  );

const commitToMemory = (key: string, committed: ContextReplaySnapshot) => {
  const existing = recall(key);
  if (existing) return existing;
  remember(key, committed);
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
        if ((await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS, nx: true })) === 'OK')
          return committed;
        const existing = parse(await redis.get(key));
        if (existing) return existing;
        await redis.set(key, value, { ex: CONTEXT_REPLAY_TTL_SECONDS });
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
    const keys = ids.map((id) => keyOf(userId, id));
    const redis = await getClient();
    if (redis) {
      try {
        const values = await withOneRetry(() => redis.mget(...keys));
        const hits = ids.flatMap((id, index) => {
          const snapshot = parse(values[index]);
          return snapshot ? [[id, snapshot] as const] : [];
        });
        if (hits.length) {
          const renew = redis.pipeline();
          for (const [id] of hits) renew.expire(keyOf(userId, id), CONTEXT_REPLAY_TTL_SECONDS);
          await renew.exec().catch(() => undefined);
        }
        return { snapshots: Object.fromEntries(hits), storeFailed: false };
      } catch (error) {
        console.warn('[contextReplay] read fell back to process memory:', error);
        return { snapshots: recallMany(userId, ids), storeFailed: true };
      }
    }
    // An enabled Redis that cannot be reached is a store failure too, not a Redis-less deployment.
    return { snapshots: recallMany(userId, ids), storeFailed: getRedisConfig().enabled };
  },
};
