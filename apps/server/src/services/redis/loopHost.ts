import type Redis from 'ioredis';

import { getAgentRuntimeRedisClient } from '@/server/modules/AgentRuntime/redis';

/** What the replicas of this server share about running calls and events. */
export interface HostStore {
  /** Takes work somebody has to do. It comes back after `leaseMs` unless it is done. */
  claim: (queue: string, limit: number, leaseMs: number) => Promise<string[]>;
  delete: (key: string) => Promise<void>;
  done: (queue: string, item: string) => Promise<void>;
  enqueue: (queue: string, items: string[]) => Promise<void>;
  get: (key: string) => Promise<string | null>;
  publish: (message: string) => Promise<void>;
  set: (key: string, value: string, ttlMs: number) => Promise<void>;
  /** False when the key is already there. */
  setNew: (key: string, value: string, ttlMs: number) => Promise<boolean>;
  subscribe: (listener: (message: string) => void) => Promise<void>;
}

const claimScript = `
local items = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
for _, item in ipairs(items) do redis.call('ZADD', KEYS[1], ARGV[3], item) end
return items`;

export function redisStore(redis: Redis, deploymentId: string): HostStore {
  // `loop:` belongs to the Go engine, whose account may be limited to it. Nothing here uses it.
  const prefix = `loop-host:${deploymentId}:`;
  const channel = `${prefix}events`;
  const ttl = (ms: number) => Math.max(1, Math.trunc(ms));
  return {
    claim: async (queue, limit, leaseMs) => {
      const now = Date.now();
      return (await redis.eval(
        claimScript,
        1,
        prefix + queue,
        now,
        limit,
        now + ttl(leaseMs),
      )) as string[];
    },
    delete: async (key) => {
      await redis.del(prefix + key);
    },
    done: async (queue, item) => {
      await redis.zrem(prefix + queue, item);
    },
    enqueue: async (queue, items) => {
      const now = Date.now();
      if (items.length) await redis.zadd(prefix + queue, ...items.flatMap((item) => [now, item]));
    },
    get: (key) => redis.get(prefix + key),
    publish: async (message) => {
      await redis.publish(channel, message);
    },
    set: async (key, value, ttlMs) => {
      await redis.set(prefix + key, value, 'PX', ttl(ttlMs));
    },
    setNew: async (key, value, ttlMs) =>
      (await redis.set(prefix + key, value, 'PX', ttl(ttlMs), 'NX')) === 'OK',
    subscribe: async (listener) => {
      const connection = redis.duplicate();
      connection.on('message', (_channel, message) => listener(message));
      // ioredis subscribes again by itself after a lost connection.
      connection.on('error', (error) => console.error('[AgentLoop] Host events', error));
      await connection.subscribe(channel);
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

let shared: HostStore | undefined;

export function createHostStore(deploymentId: string): HostStore {
  const redis = getAgentRuntimeRedisClient();
  return redis ? redisStore(redis, deploymentId) : (shared ??= memoryStore());
}
