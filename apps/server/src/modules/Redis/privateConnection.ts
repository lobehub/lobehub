import IORedis, { type Redis, type RedisOptions } from 'ioredis';

const ERROR_LOG_INTERVAL_MS = 60_000;
const MAX_RECONNECT_DELAY_MS = 2000;

/** For small commands on request paths: 1 s to connect, 1 s per command, no retries. */
const FAIL_FAST: RedisOptions = {
  commandTimeout: 1000,
  connectTimeout: 1000,
  // A command waits for at most one connection attempt, never for retries.
  maxRetriesPerRequest: 0,
};

/**
 * Connection states in which a command would only wait for a reconnect that is
 * not in progress yet. The client is reported unavailable instead.
 */
const UNAVAILABLE_STATES = new Set(['close', 'end', 'reconnecting']);

interface ClientSlot {
  client: Redis;
  url: string;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * A process-wide connection to a private-network Redis named by one URL, apart from the main
 * Redis at `REDIS_URL`. It reconnects in the background for the life of the process.
 *
 * By default it is tuned to fail fast. These settings apply to every user of the connection: large
 * values, long waits, pub/sub and blocking commands need a connection of their own with `options`
 * that suit them.
 *
 * @param slotName names the connection on globalThis, so every bundle that inlines this module
 * shares one per process
 */
export const createPrivateRedisConnection = ({
  getUrl,
  label,
  logPrefix,
  options = FAIL_FAST,
  slotName,
}: {
  getUrl: () => string | undefined;
  label: string;
  logPrefix: string;
  options?: RedisOptions;
  slotName: string;
}) => {
  const slotKey = Symbol.for(slotName);
  const slots = globalThis as unknown as Record<symbol, ClientSlot | undefined>;
  let lastErrorLoggedAt = 0;

  const open = (url: string): Redis => {
    const client = new IORedis(url, {
      retryStrategy: (times) => Math.min(times * 200, MAX_RECONNECT_DELAY_MS),
      ...options,
    });
    // Without a listener, every failed connection attempt is reported as an unhandled error.
    client.on('error', (error) => {
      const now = Date.now();
      if (now - lastErrorLoggedAt < ERROR_LOG_INTERVAL_MS) return;
      lastErrorLoggedAt = now;
      console.warn(`[${logPrefix}] connection error: ${errorMessage(error)}`);
    });
    return client;
  };

  /** Closes this process's connection, if one was opened. */
  const close = async () => {
    lastErrorLoggedAt = 0;
    slots[slotKey]?.client.disconnect();
    delete slots[slotKey];
  };

  /**
   * The shared client in whatever state it is, created on first use, or `null` without a URL. Its
   * commands wait for a reconnect as long as `options` let them.
   */
  const client = (): Redis | null => {
    const url = getUrl();
    if (!url) return null;

    let slot = slots[slotKey];
    if (slot?.url !== url || slot.client.status === 'end') {
      slot?.client.disconnect();
      slot = { client: open(url), url };
      slots[slotKey] = slot;
    }
    return slot.client;
  };

  /**
   * Like `client`, but throws when the connection is down, so callers fail at once instead of
   * queueing behind a reconnect.
   */
  const get = async (): Promise<Redis | null> => {
    const shared = client();
    if (shared && UNAVAILABLE_STATES.has(shared.status)) {
      throw new Error(`${label} connection is ${shared.status}`);
    }
    return shared;
  };

  return { client, close, get };
};
