import { RedisKeys } from '@/server/modules/Redis';
import { RedisKeyNamespace } from '@/server/modules/Redis/keys';

import { claimRedisOnce, readThroughRedis } from './cache';
import { getAgentRuntimeRedisClient, getRedisServiceClient } from './client';

const client = () => getRedisServiceClient('inboundWebhook');

const DELIVERY_WINDOW_SECONDS = 60;
const MEMBER_COUNT_TTL_MS = 5 * 60_000;

/** How long later deliveries are collected after a wake. */
export const WAKE_WINDOW_MS = 10_000;

/**
 * The remaining life of the key is all the state there is. None: the delivery wakes at once and
 * opens a window. Up to one window: it asks for the wake at the end of this window and opens the
 * next one behind it. More: that wake is already asked for, and takes this delivery along.
 *
 * KEYS[1] = window; ARGV[1] = window length ms. Returns the delay in ms, or -1.
 */
const WAKE_WINDOW_SCRIPT = `
local length = tonumber(ARGV[1])
local left = redis.call('PTTL', KEYS[1])
if left <= 0 then
  redis.call('SET', KEYS[1], '1', 'PX', length)
  return 0
end
if left > length then return -1 end
redis.call('PEXPIRE', KEYS[1], left + length)
return left
`;

/** The same window kept in this process, while no Redis can coordinate: key → end (ms). */
const localWindows = new Map<string, number>();

const enterLocalWindow = (key: string): number => {
  const now = Date.now();
  if (localWindows.size > 1000)
    for (const [other, end] of localWindows) if (end <= now) localWindows.delete(other);
  const left = (localWindows.get(key) ?? 0) - now;
  if (left > WAKE_WINDOW_MS) return -1;
  localWindows.set(key, now + Math.max(0, left) + WAKE_WINDOW_MS);
  return Math.max(0, left);
};

/** The Agent Runtime Redis has neither a key prefix nor a namespace of its own. */
const agentRuntimeKey = (key: string) => `${RedisKeyNamespace.INBOUND_WEBHOOK}:${key}`;

/**
 * Merge windows live in the Agent Runtime Redis (`AGENT_RUNTIME_REDIS_URL`), and in the main one on
 * a deployment without it.
 */
const windowStore = async () => {
  const agentRuntime = await getAgentRuntimeRedisClient();
  if (agentRuntime)
    return {
      del: (key: string) => agentRuntime.del(agentRuntimeKey(key)),
      eval: (script: string, key: string, arg: number) =>
        agentRuntime.eval(script, 1, agentRuntimeKey(key), arg),
    };
  const redis = await client();
  return (
    redis && {
      del: (key: string) => redis.del(key),
      eval: (script: string, key: string, arg: number) => redis.eval(script, 1, key, arg),
    }
  );
};

/** Wake debounce, manual check and maintenance leases shared across workers. */
export const inboundWebhook = {
  /**
   * Counts one delivery in the scope's fixed one-minute window and returns the count so far. A
   * scope is a workspace or a personal space (`deliveryScopeOf`), shared by all its webhooks of
   * every kind. The window gets its expiry before the increment, so a crash never leaves it without
   * one. Undefined without Redis: the limit is then not enforced.
   */
  async countDelivery(scope: string) {
    const redis = await client();
    if (!redis) return;
    const key = RedisKeys.inboundWebhook.deliveries(
      scope,
      Math.floor(Date.now() / (DELIVERY_WINDOW_SECONDS * 1000)),
    );
    await redis.set(key, '0', { ex: DELIVERY_WINDOW_SECONDS * 2, nx: true });
    return redis.incr(key);
  },
  /**
   * The workspace's active member count, for its delivery limit; `read` is the live count, served
   * from Redis for five minutes so a busy webhook does not count members on every call.
   */
  async workspaceMemberCount(workspaceId: string, read: () => Promise<number>) {
    return readThroughRedis(await client(), RedisKeys.inboundWebhook.members(workspaceId), read, {
      ttlMs: MEMBER_COUNT_TTL_MS,
    });
  },
  async claimWakeWindow(id: string) {
    return claimRedisOnce(await client(), RedisKeys.inboundWebhook.wake(id), 10_000);
  },
  /**
   * When the delivery that just came in for `group` should be run: `0` at once, a number of ms at
   * the end of the current window, `undefined` when a wake that will take it is already asked for.
   */
  async enterWakeWindow(id: string, group: string): Promise<number | undefined> {
    const key = RedisKeys.inboundWebhook.wakeWindow(id, group);
    let delay: number;
    try {
      const store = await windowStore();
      delay = store
        ? Number(await store.eval(WAKE_WINDOW_SCRIPT, key, WAKE_WINDOW_MS))
        : enterLocalWindow(key);
    } catch (error) {
      console.error('[inboundWebhook:window] Redis failed, merging in this process only', error);
      delay = enterLocalWindow(key);
    }
    return delay < 0 ? undefined : delay;
  },
  /** The wake a window asked for could not be queued: the next delivery asks for one again. */
  async leaveWakeWindow(id: string, group: string): Promise<void> {
    const key = RedisKeys.inboundWebhook.wakeWindow(id, group);
    localWindows.delete(key);
    try {
      await (await windowStore())?.del(key);
    } catch {
      // It ends by itself.
    }
  },
  async claimCheck(id: string) {
    return claimRedisOnce(await client(), RedisKeys.inboundWebhook.check(id), 30_000);
  },
  async claimMaintenance(id: string) {
    return claimRedisOnce(await client(), RedisKeys.inboundWebhook.maintenance(id), 60_000);
  },
  async claimSweep() {
    return claimRedisOnce(await client(), RedisKeys.inboundWebhook.sweep(), 60_000);
  },
};
