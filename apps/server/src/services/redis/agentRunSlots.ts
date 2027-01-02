import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const getClient = () => getRedisServiceClient('agentRun');

/** Whose runs one hash counts: a user id's own, or a Workspace's, shared by its members. */
export type AgentRunSlotOwnerKey = string | { workspaceId: string };

/** Field of a caller waiting for a slot, beside the leases; its value is `since:expiresAt`. */
const WAITER_PREFIX = 'wait:';

/** How long a waiting caller keeps its turn without asking again. */
export const RUN_SLOT_WAIT_TTL_MS = 45_000;

/**
 * KEYS[1] = slots hash; ARGV = holder, now, expiresAt, limit (-1 = no limit),
 * waitingSince ('' = does not wait), waiter expiresAt.
 *
 * A lease's value is when it lapses, negative while it is parked: a parked
 * lease is kept but does not count. Drops lapsed leases and waiters, then takes
 * or refreshes the holder's lease unless the other counted leases, and for a
 * waiting caller the earlier waiters, already reach the limit.
 * Returns { taken, counted leases }.
 */
const ACQUIRE_SCRIPT = `
local now = tonumber(ARGV[2])
local since = tonumber(ARGV[5])
local waiter = '${WAITER_PREFIX}' .. ARGV[1]
local entries = redis.call('HGETALL', KEYS[1])
local others = 0
local ahead = 0
local held = false
for i = 1, #entries, 2 do
  local field, value = entries[i], entries[i + 1]
  if string.sub(field, 1, ${WAITER_PREFIX.length}) == '${WAITER_PREFIX}' then
    local from, untilAt = string.match(value, '^(%d+):(%d+)$')
    if not untilAt or tonumber(untilAt) <= now then
      redis.call('HDEL', KEYS[1], field)
    elseif since and field ~= waiter then
      from = tonumber(from)
      if from < since or (from == since and field < waiter) then ahead = ahead + 1 end
    end
  else
    local expiresAt = tonumber(value)
    if math.abs(expiresAt) <= now then
      redis.call('HDEL', KEYS[1], field)
    elseif field == ARGV[1] then
      held = true
    elseif expiresAt > 0 then
      others = others + 1
    end
  end
end
local limit = tonumber(ARGV[4])
if limit >= 0 and not held and others + ahead >= limit then
  if since then
    redis.call('HSET', KEYS[1], waiter, ARGV[5] .. ':' .. ARGV[6])
    if redis.call('PTTL', KEYS[1]) < tonumber(ARGV[6]) - now then
      redis.call('PEXPIREAT', KEYS[1], ARGV[6])
    end
  end
  return { 0, others }
end
redis.call('HDEL', KEYS[1], waiter)
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
redis.call('PEXPIREAT', KEYS[1], ARGV[3])
return { 1, others + 1 }
`;

/**
 * KEYS[1] = slots hash; ARGV = holder, expiresAt, parked ('1', '0', or '' to
 * keep). Extends only a lease that still exists.
 */
const RENEW_SCRIPT = `
local current = redis.call('HGET', KEYS[1], ARGV[1])
if not current then return 0 end
local parked = ARGV[3] == '1' or (ARGV[3] == '' and tonumber(current) < 0)
redis.call('HSET', KEYS[1], ARGV[1], (parked and '-' or '') .. ARGV[2])
redis.call('PEXPIREAT', KEYS[1], ARGV[2])
return 1
`;

/** KEYS[1] = slots hash; ARGV = from holder, to holder, expiresAt. Moves a lease to a new holder id. */
const REBIND_SCRIPT = `
if redis.call('HDEL', KEYS[1], ARGV[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], ARGV[2], ARGV[3])
redis.call('PEXPIREAT', KEYS[1], ARGV[3])
return 1
`;

/**
 * KEYS[1] = slots hash; ARGV = holder, now, since, waiter expiresAt.
 * Registers (or refreshes) a waiter without taking a lease and returns the
 * number of currently counted leases, pruning lapsed leases and waiters.
 */
const REGISTER_WAITER_SCRIPT = `
local now = tonumber(ARGV[2])
local waiter = '${WAITER_PREFIX}' .. ARGV[1]
local entries = redis.call('HGETALL', KEYS[1])
local active = 0
for i = 1, #entries, 2 do
  local field, value = entries[i], entries[i + 1]
  if string.sub(field, 1, ${WAITER_PREFIX.length}) == '${WAITER_PREFIX}' then
    local _, untilAt = string.match(value, '^(%d+):(%d+)$')
    if not untilAt or tonumber(untilAt) <= now then
      redis.call('HDEL', KEYS[1], field)
    end
  else
    local expiresAt = tonumber(value)
    if math.abs(expiresAt) <= now then
      redis.call('HDEL', KEYS[1], field)
    elseif expiresAt > 0 then
      active = active + 1
    end
  end
end
redis.call('HSET', KEYS[1], waiter, ARGV[3] .. ':' .. ARGV[4])
if redis.call('PTTL', KEYS[1]) < tonumber(ARGV[4]) - now then
  redis.call('PEXPIREAT', KEYS[1], ARGV[4])
end
return active
`;

/**
 * KEYS[1] = slots hash; ARGV = now.
 * Drops lapsed waiters and returns the earliest live waiter's holderId (ordered
 * by `(since, field)` to match `ACQUIRE_SCRIPT`), or '' when none is waiting.
 */
const PEEK_WAITER_SCRIPT = `
local now = tonumber(ARGV[1])
local entries = redis.call('HGETALL', KEYS[1])
local bestField = nil
local bestFrom = nil
for i = 1, #entries, 2 do
  local field, value = entries[i], entries[i + 1]
  if string.sub(field, 1, ${WAITER_PREFIX.length}) == '${WAITER_PREFIX}' then
    local from, untilAt = string.match(value, '^(%d+):(%d+)$')
    if not untilAt or tonumber(untilAt) <= now then
      redis.call('HDEL', KEYS[1], field)
    else
      from = tonumber(from)
      if not bestFrom or from < bestFrom or (from == bestFrom and field < bestField) then
        bestFrom = from
        bestField = field
      end
    end
  end
end
if not bestField then return '' end
return string.sub(bestField, ${WAITER_PREFIX.length + 1})
`;

export type AgentRunSlotAcquireResult =
  | { inFlight: number; status: 'acquired' }
  | { inFlight: number; status: 'full' }
  | { status: 'unavailable' };

/**
 * Leases on in-flight agent runs, one hash per user or Workspace and one field per holder. A lease
 * lapses unless renewed, so a run that stops without releasing frees its slot
 * on its own. Every write sets the whole key to expire with its newest lease:
 * leases share one TTL, so no live lease outlives the key.
 *
 * Callers decide the limit; this domain only counts.
 */
export const agentRunSlots = {
  /**
   * Takes a lease for `holderId`, or refreshes the one it already holds.
   *
   * @param limit maximum counted leases, counting this one; `null` takes the
   *   lease without checking (a run that must be counted but not refused)
   * @param waitingSince makes a refused caller wait its turn: until it stops
   *   asking for {@link RUN_SLOT_WAIT_TTL_MS}, later waiters do not pass it
   * @returns `unavailable` without Redis or on a Redis error, so callers can fail open
   */
  async acquire(
    owner: AgentRunSlotOwnerKey,
    holderId: string,
    { limit, ttlMs, waitingSince }: { limit: number | null; ttlMs: number; waitingSince?: Date },
  ): Promise<AgentRunSlotAcquireResult> {
    const redis = await getClient();
    if (!redis) return { status: 'unavailable' };

    const now = Date.now();
    try {
      const [taken, inFlight] = await redis.eval<[number, number]>(
        ACQUIRE_SCRIPT,
        1,
        RedisKeys.agentRun.runSlots(owner),
        holderId,
        String(now),
        String(now + ttlMs),
        String(limit ?? -1),
        waitingSince ? String(waitingSince.getTime()) : '',
        String(now + RUN_SLOT_WAIT_TTL_MS),
      );
      return { inFlight: Number(inFlight), status: taken === 1 ? 'acquired' : 'full' };
    } catch (error) {
      console.warn('[agentRunSlots] acquire failed:', error);
      return { status: 'unavailable' };
    }
  },

  /** Best effort: removes a queued waiter entry when a waiting run is cancelled. */
  async cancelWaiter(owner: AgentRunSlotOwnerKey, holderId: string) {
    const redis = await getClient();
    if (!redis) return;

    await redis
      .hdel(RedisKeys.agentRun.runSlots(owner), `${WAITER_PREFIX}${holderId}`)
      .catch(() => undefined);
  },

  /** Best effort: who holds a lease, those that lapsed since the last acquire included. */
  async holders(owner: AgentRunSlotOwnerKey): Promise<string[]> {
    const redis = await getClient();
    const fields = await redis?.hgetall(RedisKeys.agentRun.runSlots(owner)).catch(() => undefined);
    return Object.keys(fields ?? {}).filter((field) => !field.startsWith(WAITER_PREFIX));
  },

  /** Best effort: earliest live waiter's `holderId`, or `null` when nobody is waiting. */
  async peekNextWaiter(owner: AgentRunSlotOwnerKey): Promise<string | null> {
    const redis = await getClient();
    if (!redis) return null;

    const next = await redis
      .eval<string>(PEEK_WAITER_SCRIPT, 1, RedisKeys.agentRun.runSlots(owner), String(Date.now()))
      .catch(() => '');
    return next ? String(next) : null;
  },

  /** Best effort: moves the lease taken under a provisional id to the run's real id. */
  async rebind(
    owner: AgentRunSlotOwnerKey,
    fromHolderId: string,
    toHolderId: string,
    ttlMs: number,
  ) {
    const redis = await getClient();
    if (!redis) return;

    await redis
      .eval(
        REBIND_SCRIPT,
        1,
        RedisKeys.agentRun.runSlots(owner),
        fromHolderId,
        toHolderId,
        String(Date.now() + ttlMs),
      )
      .catch(() => undefined);
  },

  /** Best effort: registers a caller in the FIFO waiter line without taking a lease. */
  async registerWaiter(
    owner: AgentRunSlotOwnerKey,
    holderId: string,
    since: Date,
    ttlMs: number = RUN_SLOT_WAIT_TTL_MS,
  ): Promise<{ inFlight: number; status: 'registered' } | { status: 'unavailable' }> {
    const redis = await getClient();
    if (!redis) return { status: 'unavailable' };

    const now = Date.now();
    try {
      const active = await redis.eval<number>(
        REGISTER_WAITER_SCRIPT,
        1,
        RedisKeys.agentRun.runSlots(owner),
        holderId,
        String(now),
        String(since.getTime()),
        String(now + ttlMs),
      );
      return { inFlight: Number(active), status: 'registered' };
    } catch (error) {
      console.warn('[agentRunSlots] registerWaiter failed:', error);
      return { status: 'unavailable' };
    }
  },

  /** Best effort: frees the holder's slot; a lease that cannot be released lapses on its own. */
  async release(owner: AgentRunSlotOwnerKey, holderId: string) {
    const redis = await getClient();
    if (!redis) return;

    await redis
      .hdel(RedisKeys.agentRun.runSlots(owner), holderId, `${WAITER_PREFIX}${holderId}`)
      .catch(() => undefined);
  },

  /**
   * Best effort: extends the holder's lease; never recreates one that already lapsed.
   *
   * @param parked `true` stops counting the lease, `false` counts it again
   *   whatever the limit; omitted, it stays as it is
   * @returns `false` when the holder has no lease; `true` without Redis or on an error
   */
  async renew(
    owner: AgentRunSlotOwnerKey,
    holderId: string,
    ttlMs: number,
    { parked }: { parked?: boolean } = {},
  ): Promise<boolean> {
    const redis = await getClient();
    if (!redis) return true;

    const renewed = await redis
      .eval<number>(
        RENEW_SCRIPT,
        1,
        RedisKeys.agentRun.runSlots(owner),
        holderId,
        String(Date.now() + ttlMs),
        parked === undefined ? '' : parked ? '1' : '0',
      )
      .catch(() => undefined);
    return renewed === undefined || Number(renewed) !== 0;
  },
};
