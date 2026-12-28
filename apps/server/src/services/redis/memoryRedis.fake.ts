/**
 * In-memory stand-in for the Redis commands of the topic summary (breaker and lease), with expiry on
 * `Date.now()` (fake timers).
 */
export const createMemoryRedis = () => {
  const store = new Map<string, { expiresAt: number; value: string }>();
  const read = (key: string) => {
    const entry = store.get(key);
    if (!entry || entry.expiresAt <= Date.now()) return null;
    return entry.value;
  };

  return {
    del: async (...keys: string[]) => keys.filter((key) => store.delete(key)).length,
    /** Knows one script: delete the key if it still holds the caller's token. */
    eval: async (script: string, _keys: number, key: string, token: string) => {
      if (!script.includes("'DEL'")) throw new Error('memoryRedis: unknown script');
      return read(key) === token ? Number(store.delete(key)) : 0;
    },
    expire: async (key: string, seconds: number) => {
      const value = read(key);
      if (value === null) return 0;
      store.set(key, { expiresAt: Date.now() + seconds * 1000, value });
      return 1;
    },
    incr: async (key: string) => {
      const next = Number(read(key) ?? 0) + 1;
      const expiresAt = read(key) === null ? Infinity : store.get(key)!.expiresAt;
      store.set(key, { expiresAt, value: String(next) });
      return next;
    },
    mget: async (...keys: string[]) => keys.map(read),
    set: async (key: string, value: string, options?: { nx?: boolean; px?: number }) => {
      if (options?.nx && read(key) !== null) return null;
      store.set(key, { expiresAt: Date.now() + (options?.px ?? Infinity), value });
      return 'OK';
    },
  };
};
