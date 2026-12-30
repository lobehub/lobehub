import IORedis, { type Redis } from 'ioredis';

import { redisEnv } from '@/envs/redis';

/**
 * The process-wide connection to the private-network Redis at `INTERNAL_REDIS_URL`.
 *
 * It is separate from the main Redis at `REDIS_URL` and is meant for small reads on
 * request paths, so it is tuned to fail fast: 1 s to connect, 1 s per command, no
 * per-command retries, and reconnects in the background for the life of the
 * process. These settings apply to every user of the connection; pub/sub and
 * blocking commands need a connection of their own.
 *
 * Only the Redis service (`@/server/services/redis`) uses it; business code reads
 * through that service's domains.
 */
const CONNECT_TIMEOUT_MS = 1000;
const COMMAND_TIMEOUT_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 2000;
const ERROR_LOG_INTERVAL_MS = 60_000;

/**
 * Connection states in which a command would only wait for a reconnect that is
 * not in progress yet. The client is reported unavailable instead.
 */
const UNAVAILABLE_STATES = new Set(['close', 'end', 'reconnecting']);

interface ClientSlot {
  client: Redis;
  url: string;
}

// On globalThis so every bundle that inlines this module shares one connection per process.
const SLOT_KEY = Symbol.for('lobehub.internalRedis.client');
type GlobalWithSlot = typeof globalThis & { [SLOT_KEY]?: ClientSlot };
const globalSlot = globalThis as GlobalWithSlot;

let lastErrorLoggedAt = 0;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The `INTERNAL_REDIS_URL` value, or `undefined` when it is not set. */
export const getInternalRedisUrl = () => redisEnv.INTERNAL_REDIS_URL || undefined;

const createClient = (url: string): Redis => {
  const client = new IORedis(url, {
    commandTimeout: COMMAND_TIMEOUT_MS,
    connectTimeout: CONNECT_TIMEOUT_MS,
    // A command waits for at most one connection attempt, never for retries.
    maxRetriesPerRequest: 0,
    retryStrategy: (times) => Math.min(times * 200, MAX_RECONNECT_DELAY_MS),
  });
  // Without a listener, every failed connection attempt is reported as an unhandled error.
  client.on('error', (error) => {
    const now = Date.now();
    if (now - lastErrorLoggedAt < ERROR_LOG_INTERVAL_MS) return;
    lastErrorLoggedAt = now;
    console.warn(`[InternalRedis] connection error: ${errorMessage(error)}`);
  });
  return client;
};

const getClient = (url: string): Redis => {
  const slot = globalSlot[SLOT_KEY];
  if (slot?.url === url && slot.client.status !== 'end') return slot.client;
  if (slot) {
    delete globalSlot[SLOT_KEY];
    slot.client.disconnect();
  }

  const client = createClient(url);
  globalSlot[SLOT_KEY] = { client, url };
  return client;
};

/**
 * The shared client, created on first use, or `null` when `INTERNAL_REDIS_URL` is
 * not set. Throws when the connection is down, so callers fail at once instead of
 * queueing behind a reconnect.
 */
export const getInternalRedisClient = async (): Promise<Redis | null> => {
  const url = getInternalRedisUrl();
  if (!url) return null;

  const client = getClient(url);
  if (UNAVAILABLE_STATES.has(client.status)) {
    throw new Error(`internal Redis connection is ${client.status}`);
  }
  return client;
};

/** Closes this process's connection, if one was opened. */
export const closeInternalRedisClient = async () => {
  lastErrorLoggedAt = 0;
  const slot = globalSlot[SLOT_KEY];
  if (!slot) return;
  delete globalSlot[SLOT_KEY];
  slot.client.disconnect();
};
