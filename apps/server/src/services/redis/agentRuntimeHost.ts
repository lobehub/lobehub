import { Code, ConnectError } from '@connectrpc/connect';
import type Redis from 'ioredis';

import { getAgentRuntimeRedisClient } from '@/server/modules/AgentRuntime/redis';
import { isRedisDisabledByEnv } from '@/server/modules/Redis';
import { getEngineHostRedisClient, getEngineRedisUrl } from '@/server/modules/Redis/engine';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

/**
 * The second part of every key of this store: `agent:<area>:<deploymentId>:…`. The Go services
 * have others (`go/internal/redisdb`). Both may use one Redis, and neither touches keys of the other.
 */
export const HOST_AREAS = ['approval', 'child', 'steer', 'tool', 'turn'] as const;
export type HostKey = `${(typeof HOST_AREAS)[number]}:${string}`;

/** What the replicas of this server share about running calls and events. */
export interface HostStore {
  /** Takes work somebody has to do. It comes back after `leaseMs` unless it is done. */
  claim: (queue: HostKey, limit: number, leaseMs: number) => Promise<string[]>;
  delete: (key: HostKey) => Promise<void>;
  done: (queue: HostKey, item: string) => Promise<void>;
  enqueue: (queue: HostKey, items: string[]) => Promise<void>;
  get: (key: HostKey) => Promise<string | null>;
  publish: (message: string) => Promise<void>;
  set: (key: HostKey, value: string, ttlMs: number) => Promise<void>;
  /** False when the key is already there. */
  setNew: (key: HostKey, value: string, ttlMs: number) => Promise<boolean>;
  subscribe: (listener: (message: string) => void) => Promise<void>;
}

const claimScript = `
local items = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
for _, item in ipairs(items) do redis.call('ZADD', KEYS[1], ARGV[3], item) end
return items`;

export function redisStore(redis: Redis, deploymentId: string): HostStore {
  const nameOf = (key: HostKey) => {
    const end = key.indexOf(':');
    return `agent:${key.slice(0, end)}:${deploymentId}:${key.slice(end + 1)}`;
  };
  const channel = nameOf('tool:events');
  const ttl = (ms: number) => Math.max(1, Math.trunc(ms));
  return {
    claim: async (queue, limit, leaseMs) => {
      const now = Date.now();
      return (await redis.eval(
        claimScript,
        1,
        nameOf(queue),
        now,
        limit,
        now + ttl(leaseMs),
      )) as string[];
    },
    delete: async (key) => {
      await redis.del(nameOf(key));
    },
    done: async (queue, item) => {
      await redis.zrem(nameOf(queue), item);
    },
    enqueue: async (queue, items) => {
      const now = Date.now();
      if (items.length) await redis.zadd(nameOf(queue), ...items.flatMap((item) => [now, item]));
    },
    get: (key) => redis.get(nameOf(key)),
    publish: async (message) => {
      await redis.publish(channel, message);
    },
    set: async (key, value, ttlMs) => {
      await redis.set(nameOf(key), value, 'PX', ttl(ttlMs));
    },
    setNew: async (key, value, ttlMs) =>
      (await redis.set(nameOf(key), value, 'PX', ttl(ttlMs), 'NX')) === 'OK',
    subscribe: async (listener) => {
      const connection = redis.duplicate();
      connection.on('message', (_channel, message) => listener(message));
      // ioredis subscribes again by itself after a lost connection.
      connection.on('error', (error) =>
        turnLog.error('The channel of the tool host was interrupted', { error }),
      );
      try {
        await connection.subscribe(channel);
      } catch (error) {
        // The caller tries again with a connection of its own.
        connection.disconnect();
        throw error;
      }
    },
  };
}

/** A server without Redis has one replica, so its memory is all there is. */
export function memoryStore(): HostStore {
  const values = new Map<string, { expiresAt: number; value: string }>();
  const queues = new Map<string, Map<string, number>>();
  const listeners: ((message: string) => void)[] = [];
  const read = (key: string) => {
    const found = values.get(key);
    if (found && found.expiresAt > Date.now()) return found.value;
    values.delete(key);
    return null;
  };
  const write = (key: string, value: string, ttlMs: number) => {
    for (const [id, item] of values) if (item.expiresAt <= Date.now()) values.delete(id);
    values.set(key, { expiresAt: Date.now() + ttlMs, value });
  };
  return {
    claim: async (queue, limit, leaseMs) => {
      const now = Date.now();
      const items = queues.get(queue) ?? new Map<string, number>();
      const due = [...items].filter(([, at]) => at <= now).sort((a, b) => a[1] - b[1]);
      const taken = due.slice(0, limit).map(([item]) => item);
      for (const item of taken) items.set(item, now + leaseMs);
      return taken;
    },
    delete: async (key) => {
      values.delete(key);
    },
    done: async (queue, item) => {
      queues.get(queue)?.delete(item);
    },
    enqueue: async (queue, items) => {
      const known = queues.get(queue) ?? new Map<string, number>();
      for (const item of items) known.set(item, Date.now());
      queues.set(queue, known);
    },
    get: async (key) => read(key),
    publish: async (message) => {
      for (const listener of listeners) listener(message);
    },
    set: async (key, value, ttlMs) => write(key, value, ttlMs),
    setNew: async (key, value, ttlMs) => {
      if (read(key) !== null) return false;
      write(key, value, ttlMs);
      return true;
    },
    subscribe: async (listener) => {
      listeners.push(listener);
    },
  };
}

/** `metadata.turn.hostStore` of a turn whose keys are in the Redis at `AGENT_RUNTIME_REDIS_URL`. */
export const ENGINE_REDIS = 'agent-runtime';

/**
 * The stores of this server, while the keys move from `REDIS_URL` to the Redis of the agent engine.
 * Each turn says in its row where its keys are, and keeps to it until it ends: with half of them in
 * each, a tool could run twice. Every new turn has them in the Redis of the engine, if there is one.
 * One without a mark began before that, and still ends in the main store.
 */
export interface HostStores {
  /**
   * All in use, for what may be in either, and for what both have to agree on during a deployment:
   * the main one first, which servers of the last version use, and then `shared`.
   */
  all: HostStore[];
  /** The one at `REDIS_URL`, or process memory without it. */
  main: HostStore;
  /** For keys that belong to no turn: the Redis of the agent engine, or the main store without it. */
  shared: HostStore;
  /**
   * Where the keys of a turn are. Those about its children are with it as well, not with them.
   *
   * It never falls back to another store. One that this server cannot reach fails with
   * `Unavailable`, upon which the engine tries again.
   */
  storeOf: (turn: { metadata?: unknown }) => HostStore;
}

const unavailable = (cause?: unknown) =>
  new ConnectError(
    'The execution service is temporarily unavailable.',
    Code.Unavailable,
    undefined,
    undefined,
    cause,
  );

const overEach = (
  store: HostStore,
  over: (name: string, run: () => Promise<unknown>) => Promise<unknown>,
) =>
  Object.fromEntries(
    Object.entries(store).map(([name, run]) => [
      name,
      (...args: unknown[]) =>
        over(name, () => (run as (...args: unknown[]) => Promise<unknown>)(...args)),
    ]),
  ) as unknown as HostStore;

/** Says `Unavailable` for whatever goes wrong with Redis. */
export const engineStore = (redis: Redis, deploymentId: string) =>
  overEach(redisStore(redis, deploymentId), async (command, run) => {
    try {
      return await run();
    } catch (error) {
      turnLog.warn('The Redis of the agent engine did not take a command', { command, error });
      // It is connected and does not answer. Nothing else would notice that the peer is gone.
      if (redis.status === 'ready' && (error as Error)?.message === 'Command timed out')
        redis.disconnect(true);
      throw unavailable(error);
    }
  });

const marked = (turn: { metadata?: unknown }) =>
  (turn.metadata as { turn?: { hostStore?: unknown } } | null | undefined)?.turn?.hostStore;

export function hostStores(main: HostStore, engine?: HostStore): HostStores {
  const missing = overEach(main, async () => {
    throw unavailable();
  });
  return {
    all: engine ? [main, engine] : [main],
    main,
    shared: engine ?? main,
    storeOf: (turn) => {
      const mark = marked(turn);
      if (mark === undefined) return main;
      return (mark === ENGINE_REDIS && engine) || missing;
    },
  };
}

let shared: HostStore | undefined;

export function createHostStores(deploymentId: string): HostStores {
  const redis = getAgentRuntimeRedisClient();
  const engine = isRedisDisabledByEnv() ? null : getEngineHostRedisClient();
  return hostStores(
    redis ? redisStore(redis, deploymentId) : (shared ??= memoryStore()),
    engine ? engineStore(engine, deploymentId) : undefined,
  );
}

/** Whether this server has a Redis of the agent engine, which a new turn is marked with then. */
export const hasEngineRedis = () => !isRedisDisabledByEnv() && !!getEngineRedisUrl();
