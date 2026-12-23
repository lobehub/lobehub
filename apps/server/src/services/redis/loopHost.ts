import type Redis from 'ioredis';

import { getAgentRuntimeRedisClient } from '@/server/modules/AgentRuntime/redis';

/** What the replicas of this server share about running calls and events. */
export interface HostStore {
  delete: (key: string) => Promise<void>;
  get: (key: string) => Promise<string | null>;
  publish: (message: string) => Promise<void>;
  set: (key: string, value: string, ttlMs: number) => Promise<void>;
  /** False when the key is already there. */
  setNew: (key: string, value: string, ttlMs: number) => Promise<boolean>;
  subscribe: (listener: (message: string) => void) => Promise<void>;
}

export function redisStore(redis: Redis, deploymentId: string): HostStore {
  const prefix = `loop:host:${deploymentId}:`;
  const channel = `${prefix}events`;
  const ttl = (ms: number) => Math.max(1, Math.trunc(ms));
  return {
    delete: async (key) => {
      await redis.del(prefix + key);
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
    delete: async (key) => {
      values.delete(key);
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
