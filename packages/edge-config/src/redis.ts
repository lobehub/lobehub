import createDebug from 'debug';
import type { Redis } from 'ioredis';

import { getInternalRedisClient } from './internalRedis';

const debug = createDebug('lobe-server:edge-config');

/**
 * Each Edge Config item lives in its own Redis string key, `edge-config:<item>`,
 * holding the item's value as `JSON.stringify` wrote it. A missing key means the
 * item is not set. Whatever writes the store must follow the same layout.
 */
export const toEdgeConfigRedisKey = (key: string) => `edge-config:${key}`;

const WARN_INTERVAL_MS = 60_000;
// After a failed read, skip the store for a while: a hung server would otherwise
// cost every request the full command timeout.
const FAILURE_COOLDOWN_MS = 5000;

const lastWarnedAt = new Map<string, number>();
let skipUntil = 0;

/** console.warn, at most once a minute per topic, so an outage does not flood the logs. */
const warnThrottled = (topic: string, message: string) => {
  const now = Date.now();
  const last = lastWarnedAt.get(topic);
  if (last !== undefined && now - last < WARN_INTERVAL_MS) return;
  lastWarnedAt.set(topic, now);
  console.warn(`[EdgeConfig] ${message}`);
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const fetchRaw = async (client: Redis, redisKeys: string[]): Promise<(string | null)[]> => {
  try {
    return await client.mget(...redisKeys);
  } catch (error) {
    // A cluster-mode store rejects a multi-key read whose keys sit in different
    // hash slots. On a single shard each key on its own is still a valid read; a
    // multi-shard cluster answers MOVED instead, which this client does not follow.
    if (redisKeys.length > 1 && errorMessage(error).startsWith('CROSSSLOT')) {
      debug('MGET crosses hash slots, reading %d keys one by one', redisKeys.length);
      return Promise.all(redisKeys.map((key) => client.get(key)));
    }
    throw error;
  }
};

/**
 * Reads Edge Config items from the internal Redis (`INTERNAL_REDIS_URL`) with one MGET.
 *
 * The result holds only the items that are set, like the Vercel SDK's `getAll`.
 * It never throws: when the store cannot be read, every item counts as not set
 * (and the store is skipped for a few seconds), and an item whose value is not
 * valid JSON counts as not set on its own. Both are logged, so callers fall back
 * exactly as they do for a missing item.
 */
export const readEdgeConfigFromRedis = async (
  keys: readonly string[],
): Promise<Record<string, unknown>> => {
  const values: Record<string, unknown> = {};
  if (keys.length === 0) return values;
  if (Date.now() < skipUntil) {
    debug('Redis read skipped after a recent failure: %o', keys);
    return values;
  }

  let raw: (string | null)[];
  try {
    const client = await getInternalRedisClient();
    if (!client) throw new Error('INTERNAL_REDIS_URL is not set');
    raw = await fetchRaw(client, keys.map(toEdgeConfigRedisKey));
  } catch (error) {
    skipUntil = Date.now() + FAILURE_COOLDOWN_MS;
    warnThrottled(
      'read',
      `Redis read failed, treating items as not set (${keys.join(', ')}): ${errorMessage(error)}`,
    );
    return values;
  }

  keys.forEach((key, index) => {
    const value = raw[index];
    if (value === null || value === undefined) return;
    try {
      values[key] = JSON.parse(value);
    } catch {
      warnThrottled(`json:${key}`, `Redis value of "${key}" is not valid JSON, ignoring it`);
    }
  });
  debug('Redis read %o, set: %o', keys, Object.keys(values));
  return values;
};

/** Clears the read cooldown and log throttling. */
export const resetEdgeConfigRedisState = () => {
  lastWarnedAt.clear();
  skipUntil = 0;
};
