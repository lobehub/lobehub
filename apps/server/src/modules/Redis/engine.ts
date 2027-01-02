import { redisEnv } from '@/envs/redis';

import { createPrivateRedisConnection } from './privateConnection';

/** The `AGENT_RUNTIME_REDIS_URL` value, or `undefined` when it is not set. */
export const getEngineRedisUrl = () => redisEnv.AGENT_RUNTIME_REDIS_URL || undefined;

/**
 * The process-wide connection to the Redis at `AGENT_RUNTIME_REDIS_URL`: the instance the Go
 * agent engine keeps its turns in. The URL may carry an account of this server's own.
 *
 * NOTICE: this is not `getAgentRuntimeRedisClient` of `@/server/modules/AgentRuntime/redis`, which
 * connects to `REDIS_URL` and holds the state of the previous engine.
 *
 * - The engine owns the keys that `go/internal/redisdb` names. This server reads and writes only
 *   its own.
 * - It may run in cluster mode behind one address (ElastiCache Serverless), so the keys of one
 *   command, transaction or script must share a slot, and there is no `KEYS`.
 * - It fails fast, for small commands on request paths. See `privateConnection.ts`.
 *
 * Only the Redis service (`@/server/services/redis`) uses it.
 */
const connection = createPrivateRedisConnection({
  getUrl: getEngineRedisUrl,
  label: 'Agent engine Redis',
  logPrefix: 'EngineRedis',
  slotName: 'lobehub.engineRedis.client',
});

/** Throws while the connection is down. `null` when `AGENT_RUNTIME_REDIS_URL` is not set. */
export const getEngineRedisClient = connection.get;

/** Closes this process's connection, if one was opened. */
export const closeEngineRedisClient = connection.close;

/**
 * A second connection to the same Redis, for what this server keeps about running turns
 * (`@/server/services/redis/agentRuntimeHost`). A command of it carries the work of a run, so it
 * waits for a reconnect instead of failing: a claim that is given up at each short break would stop
 * a tool, and a result of several MB does not fit in a second.
 *
 * - `maxRetriesPerRequest` is that of the connection to `REDIS_URL`, which has these keys without this one.
 * - `commandTimeout` bounds the wait, which that one does not: with a peer that vanished, a command
 *   would hang until the system gives the connection up. It also covers the time in the queue, so it
 *   is longer than the four attempts to connect.
 */
const hostConnection = createPrivateRedisConnection({
  getUrl: getEngineRedisUrl,
  label: 'Agent engine Redis',
  logPrefix: 'EngineRedis host',
  options: { commandTimeout: 15_000, connectTimeout: 3000, maxRetriesPerRequest: 3 },
  slotName: 'lobehub.engineRedis.host',
});

/** In whatever state it is. `null` when `AGENT_RUNTIME_REDIS_URL` is not set. */
export const getEngineHostRedisClient = hostConnection.client;

/** Closes this process's connection, if one was opened. */
export const closeEngineHostRedisClient = hostConnection.close;
