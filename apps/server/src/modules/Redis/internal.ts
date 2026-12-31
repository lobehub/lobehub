import { redisEnv } from '@/envs/redis';

import { createPrivateRedisConnection } from './privateConnection';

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
/** The `INTERNAL_REDIS_URL` value, or `undefined` when it is not set. */
export const getInternalRedisUrl = () => redisEnv.INTERNAL_REDIS_URL || undefined;

const connection = createPrivateRedisConnection({
  getUrl: getInternalRedisUrl,
  label: 'internal Redis',
  logPrefix: 'InternalRedis',
  slotName: 'lobehub.internalRedis.client',
});

/**
 * The shared client, created on first use, or `null` when `INTERNAL_REDIS_URL` is
 * not set. Throws when the connection is down, so callers fail at once instead of
 * queueing behind a reconnect.
 */
export const getInternalRedisClient = connection.get;

/** Closes this process's connection, if one was opened. */
export const closeInternalRedisClient = connection.close;
