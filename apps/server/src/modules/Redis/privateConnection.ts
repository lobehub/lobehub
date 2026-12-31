import IORedis, { type Redis } from 'ioredis';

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

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * A process-wide connection to a private-network Redis named by one URL, apart from the main
 * Redis at `REDIS_URL`. It is meant for small commands on request paths, so it is tuned to fail
 * fast: 1 s to connect, 1 s per command, no per-command retries, and reconnects in the background
 * for the life of the process. These settings apply to every user of the connection; pub/sub and
 * blocking commands need a connection of their own.
 *
 * @param slotName names the connection on globalThis, so every bundle that inlines this module
 * shares one per process
 */
export const createPrivateRedisConnection = ({
  getUrl,
  label,
  logPrefix,
  slotName,
}: {
  getUrl: () => string | undefined;
  label: string;
  logPrefix: string;
  slotName: string;
}) => {
  const slotKey = Symbol.for(slotName);
  const slots = globalThis as unknown as Record<symbol, ClientSlot | undefined>;
  let lastErrorLoggedAt = 0;

  const open = (url: string): Redis => {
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
   * The shared client, created on first use, or `null` without a URL. Throws when the connection
   * is down, so callers fail at once instead of queueing behind a reconnect.
   */
  const get = async (): Promise<Redis | null> => {
    const url = getUrl();
    if (!url) return null;

    let slot = slots[slotKey];
    if (slot?.url !== url || slot.client.status === 'end') {
      slot?.client.disconnect();
      slot = { client: open(url), url };
      slots[slotKey] = slot;
    }
    if (UNAVAILABLE_STATES.has(slot.client.status)) {
      throw new Error(`${label} connection is ${slot.client.status}`);
    }
    return slot.client;
  };

  return { close, get };
};
