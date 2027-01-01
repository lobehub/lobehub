import { RedisKeys } from '@/server/modules/Redis';

import {
  getPatientRedisServiceClient,
  getRedisServiceClient,
  getRedisServiceReadClient,
} from './client';

/** Every command that writes, on the short-timeout client behind the scope's circuit. */
const getClient = () => getRedisServiceClient('agentSteer');
/**
 * A read with a safe answer without Redis (`[]`, `0`, unknown): patient, so a stall or a
 * slow round trip does not fail it, and `null` while the circuit is open.
 */
const getReadClient = () => getRedisServiceReadClient('agentSteer');
/**
 * A read where "no Redis" must not read as "empty": patient, and it reads through an open
 * circuit, since its caller would otherwise fail outright (see each use).
 */
const getPatientClient = () => getPatientRedisServiceClient('agentSteer');

// A queue outlives a long run with room to spare; one abandoned by a run that
// never ended expires instead of being replayed into a later, unrelated turn.
const QUEUE_TTL_SECONDS = 24 * 60 * 60;

/**
 * How long a drained batch belongs to the run that took it. Delivery (joining
 * the run, or starting the next turn) finishes well within it; a batch its run
 * never settled — a crash, a timed-out drain, Redis gone between drain and
 * settle — goes back to the queue once it lapses, so nothing is lost.
 */
const PROCESSING_LEASE_MS = 5 * 60 * 1000;

/**
 * Upper bound on follow-ups waiting behind one turn, counting the ones a run
 * has taken but not yet delivered (they may still come back).
 */
export const STEER_QUEUE_MAX_ENTRIES = 20;

/**
 * One user's queue on one conversation surface: the topic's main spine, or one
 * of its threads. Keyed by the user too — workspace members can each have a run
 * on the same surface, and each run drains only its own owner's follow-ups.
 */
export interface SteerQueueScope {
  threadId?: string | null;
  topicId: string;
  userId: string;
}

export interface SteerQueueEntry {
  createdAt: number;
  id: string;
  /**
   * Joins the run it was queued behind, or nothing: it stays bound to that run
   * (as `=<operation>`) when it is returned or its batch lapses, only that
   * run's own reads take it, and the run-end hand-back never does. Whoever
   * queued it takes it out (`remove`) once the run ended without it.
   */
  joinOnly?: true;
}

/**
 * The append outcome is unknown: the command failed, and so did taking the
 * entry back. The caller must not tell the client to send directly (the stored
 * copy could still start); retrying the append with the same entry id settles it.
 */
export class SteerQueueWriteUnknownError extends Error {
  constructor(cause: unknown) {
    super('The follow-up may or may not have been queued; retry with the same id', { cause });
    this.name = 'SteerQueueWriteUnknownError';
  }
}

/**
 * There was no Redis client (its circuit is open after failed commands, it
 * could not connect, or Redis is off), so this call sent no command: nothing
 * was taken, written or renewed. Unlike a command that failed after it was sent, the outcome is not
 * in doubt; a caller that only polls can wait and try again.
 */
export class SteerQueueUnavailableError extends Error {
  constructor(action: string) {
    super(`Redis is unavailable to ${action}`);
    this.name = 'SteerQueueUnavailableError';
  }
}

/**
 * Entries waiting on the surface but bound to no run — returned after a failed
 * delivery or reclaimed from a lapsed batch. The next run that drains the
 * surface takes them.
 */
const UNBOUND = '*';

/** Prefix of the run a join-only entry is held by (see {@link SteerQueueEntry.joinOnly}). */
const HELD = '=';

// Each item is `<entry id>\t<operation it waits behind>\n<entry JSON>`, so the
// scripts can match ids and operations without parsing JSON. A drained batch is
// `<lease expiry ms>` followed by its items, each after a 0x1E separator —
// a character neither an entry id nor `JSON.stringify` output ever contains.
const encode = (entry: SteerQueueEntry, operationId: string) =>
  `${entry.id}\t${entry.joinOnly ? HELD : ''}${operationId}\n${JSON.stringify(entry)}`;

/** Lua helpers shared by the scripts below. */
const LUA_HELPERS = `
local SEP = string.char(30)
local function header(item)
  local nl = string.find(item, '\\n', 1, true)
  if not nl then return nil, nil end
  local head = string.sub(item, 1, nl - 1)
  local tab = string.find(head, '\\t', 1, true)
  if not tab then return nil, nil end
  return string.sub(head, 1, tab - 1), string.sub(head, tab + 1)
end
local function takes(item, op)
  local _, behind = header(item)
  return behind == op or behind == '${UNBOUND}' or behind == '${HELD}' .. op
end
local function held(behind)
  return behind ~= nil and string.sub(behind, 1, 1) == '${HELD}'
end
-- A join-only entry stays held by its run; any other goes back behind the given
-- run, or unbound without one.
local function rebind(item, op)
  local id, behind = header(item)
  if held(behind) then return item end
  local nl = string.find(item, '\\n', 1, true)
  return id .. '\\t' .. (op or '${UNBOUND}') .. string.sub(item, nl)
end
local function splitBatch(batch)
  local parts = {}
  local from = 1
  while true do
    local at = string.find(batch, SEP, from, true)
    if not at then
      table.insert(parts, string.sub(batch, from))
      break
    end
    table.insert(parts, string.sub(batch, from, at - 1))
    from = at + 1
  end
  local expiry = tonumber(table.remove(parts, 1))
  return expiry, parts
end
local function joinBatch(expiry, items)
  return tostring(expiry) .. SEP .. table.concat(items, SEP)
end
local function pushFront(qkey, items, op)
  if #items == 0 then return end
  for i = #items, 1, -1 do redis.call('LPUSH', qkey, rebind(items[i], op)) end
  -- A drain that took the whole list deleted the queue key; the push recreated
  -- it without a TTL, and an abandoned follow-up must still expire.
  redis.call('EXPIRE', qkey, ${QUEUE_TTL_SECONDS})
end
local function reclaimLapsed(qkey, pkey, now)
  local all = redis.call('HGETALL', pkey)
  for i = 1, #all, 2 do
    local expiry, items = splitBatch(all[i + 1])
    if expiry <= now then
      pushFront(qkey, items)
      redis.call('HDEL', pkey, all[i])
    end
  end
end
local function inFlight(pkey)
  local n = 0
  for _, batch in ipairs(redis.call('HVALS', pkey)) do
    local _, items = splitBatch(batch)
    n = n + #items
  end
  return n
end
`;

/**
 * Idempotent by entry id: a retried append of an id still queued answers the
 * current length, and of an id a drain already took answers -2, instead of
 * adding a copy. The bound counts entries in drained batches too.
 *
 * KEYS[1] = queue; KEYS[2] = taken ids; KEYS[3] = drained batches;
 * ARGV[1] = entry id; ARGV[2] = item; ARGV[3] = ttl; ARGV[4] = max
 */
const APPEND_SCRIPT = `${LUA_HELPERS}
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then return -2 end
local items = redis.call('LRANGE', KEYS[1], 0, -1)
for _, item in ipairs(items) do
  local id = header(item)
  if id == ARGV[1] then return #items end
end
if #items + inFlight(KEYS[3]) >= tonumber(ARGV[4]) then return -1 end
local length = redis.call('RPUSH', KEYS[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return length
`;

/**
 * Puts entries before everything that waits, in their order. An id that is
 * queued, on its way to a run or was taken before is left out, so a repeated
 * call adds nothing.
 *
 * KEYS[1] = queue; KEYS[2] = taken ids; KEYS[3] = drained batches;
 * ARGV[1] = ttl; ARGV[2..] = items
 */
const PREPEND_SCRIPT = `${LUA_HELPERS}
local known = {}
for _, item in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do known[header(item)] = true end
for _, batch in ipairs(redis.call('HVALS', KEYS[3])) do
  local _, items = splitBatch(batch)
  for _, item in ipairs(items) do known[header(item)] = true end
end
local added = 0
for i = #ARGV, 2, -1 do
  local id = header(ARGV[i])
  if not known[id] and redis.call('SISMEMBER', KEYS[2], id) == 0 then
    redis.call('LPUSH', KEYS[1], ARGV[i])
    known[id] = true
    added = added + 1
  end
end
if added > 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return added
`;

/** KEYS[1] = queue */
const LIST_SCRIPT = `return redis.call('LRANGE', KEYS[1], 0, -1)`;

/**
 * Waiting entries and those in drained batches, read in one step so an entry
 * moving between the two is never missed. A batch whose lease lapsed goes back
 * to the queue first: nothing is delivering it any more.
 *
 * KEYS[1] = queue; KEYS[2] = drained batches; ARGV[1] = now ms.
 * Returns `{ waiting, delivering }`.
 */
const SNAPSHOT_SCRIPT = `${LUA_HELPERS}
reclaimLapsed(KEYS[1], KEYS[2], tonumber(ARGV[1]))
local delivering = {}
for _, batch in ipairs(redis.call('HVALS', KEYS[2])) do
  local _, items = splitBatch(batch)
  for _, item in ipairs(items) do table.insert(delivering, item) end
end
return { redis.call('LRANGE', KEYS[1], 0, -1), delivering }
`;

/**
 * Where one entry is, in one step — and with ARGV[2] = 'remove', takes it out
 * when it is still waiting. Returns `removed`, `queued`, `delivering` (a run
 * took it and has not settled), `taken` (delivered) or `absent`.
 *
 * A batch whose lease lapsed goes back to the queue first, as in a drain.
 *
 * KEYS[1] = queue; KEYS[2] = taken ids; KEYS[3] = drained batches;
 * ARGV[1] = id; ARGV[2] = 'remove' | 'peek'; ARGV[3] = now ms
 */
const ENTRY_STATE_SCRIPT = `${LUA_HELPERS}
reclaimLapsed(KEYS[1], KEYS[3], tonumber(ARGV[3]))
for _, item in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do
  if header(item) == ARGV[1] then
    if ARGV[2] == 'remove' then
      redis.call('LREM', KEYS[1], 1, item)
      return 'removed'
    end
    return 'queued'
  end
end
for _, batch in ipairs(redis.call('HVALS', KEYS[3])) do
  local _, items = splitBatch(batch)
  for _, item in ipairs(items) do
    if header(item) == ARGV[1] then return 'delivering' end
  end
end
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then return 'taken' end
return 'absent'
`;

export type SteerQueueEntryState = 'absent' | 'delivering' | 'queued' | 'removed' | 'taken';

/**
 * Entries a run would take: queued ones it owns, plus any in a lapsed batch
 * (they go back unbound on the next drain; a join-only one counts only for
 * the run that holds it).
 *
 * KEYS[1] = queue; KEYS[2] = drained batches; ARGV[1] = operation id; ARGV[2] = now ms
 */
const LENGTH_SCRIPT = `${LUA_HELPERS}
local count = 0
for _, item in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do
  if takes(item, ARGV[1]) then count = count + 1 end
end
for _, batch in ipairs(redis.call('HVALS', KEYS[2])) do
  local expiry, items = splitBatch(batch)
  if expiry <= tonumber(ARGV[2]) then
    for _, item in ipairs(items) do
      -- Back unbound, so anyone's; a join-only entry only its own run's.
      local _, behind = header(item)
      if not held(behind) or takes(item, ARGV[1]) then count = count + 1 end
    end
  end
end
return count
`;

/**
 * The entries a run would take, in the order a drain would take them, read
 * without taking them: those in a lapsed batch first (a drain returns them to
 * the head of the queue, unbound — a join-only entry only for its own run),
 * then the waiting ones bound to it, to nobody or to a run confirmed ended.
 *
 * KEYS[1] = queue; KEYS[2] = drained batches; ARGV[1] = operation id;
 * ARGV[2] = now ms; ARGV[3..] = runs confirmed ended.
 */
const PEEK_SCRIPT = `${LUA_HELPERS}
local ended = {}
for i = 3, #ARGV do ended[ARGV[i]] = true end
local items = {}
for _, batch in ipairs(redis.call('HVALS', KEYS[2])) do
  local expiry, batchItems = splitBatch(batch)
  if expiry <= tonumber(ARGV[2]) then
    -- Returned to the front one batch after another: a later batch lands ahead.
    local front = {}
    for _, item in ipairs(batchItems) do
      local _, behind = header(item)
      if not held(behind) or takes(item, ARGV[1]) then table.insert(front, item) end
    end
    for _, item in ipairs(items) do table.insert(front, item) end
    items = front
  end
end
for _, item in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do
  local _, behind = header(item)
  if takes(item, ARGV[1]) or (behind and ended[behind]) then table.insert(items, item) end
end
return items
`;

/** KEYS[1] = queue; ARGV[1] = entry id. Returns 1 when this call removed it. */
const REMOVE_SCRIPT = `${LUA_HELPERS}
for _, item in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do
  local id = header(item)
  if id == ARGV[1] then return redis.call('LREM', KEYS[1], 1, item) end
end
return 0
`;

/**
 * Moves the entries a run owns into a drained batch under `drainId`, in one
 * step: those queued behind it, unbound ones, and those behind a run confirmed
 * ended; join-only entries it holds only when ARGV[6] is '1', and never one
 * another run holds. Entries behind any other run stay. Lapsed batches go back
 * to the queue first. Retrying with the same `drainId` returns the same batch, so a drain
 * whose response was lost can be read back. Taken ids are recorded so a retried
 * append of one is recognized.
 *
 * KEYS[1] = queue; KEYS[2] = taken ids; KEYS[3] = drained batches;
 * ARGV[1] = operation id; ARGV[2] = drain id; ARGV[3] = now ms; ARGV[4] = lease ms;
 * ARGV[5] = ttl; ARGV[6] = '1' to take join-only entries it holds;
 * ARGV[7..] = runs confirmed ended
 */
const DRAIN_SCRIPT = `${LUA_HELPERS}
local now = tonumber(ARGV[3])
local withHeld = ARGV[6] == '1'
reclaimLapsed(KEYS[1], KEYS[3], now)
local existing = redis.call('HGET', KEYS[3], ARGV[2])
if existing then
  local _, items = splitBatch(existing)
  return items
end
local ended = {}
for i = 7, #ARGV do ended[ARGV[i]] = true end
local taken = {}
local kept = {}
for _, item in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do
  local id, behind = header(item)
  local owned
  if held(behind) then
    owned = withHeld and behind == '${HELD}' .. ARGV[1]
  else
    owned = takes(item, ARGV[1]) or (behind and ended[behind])
  end
  if owned then
    table.insert(taken, item)
    if id then redis.call('SADD', KEYS[2], id) end
  else
    table.insert(kept, item)
  end
end
if #taken == 0 then return taken end
redis.call('HSET', KEYS[3], ARGV[2], joinBatch(now + tonumber(ARGV[4]), taken))
redis.call('EXPIRE', KEYS[3], ARGV[5])
redis.call('EXPIRE', KEYS[2], ARGV[5])
local ttl = redis.call('TTL', KEYS[1])
redis.call('DEL', KEYS[1])
if #kept > 0 then
  redis.call('RPUSH', KEYS[1], unpack(kept))
  redis.call('EXPIRE', KEYS[1], ttl > 0 and ttl or ARGV[5])
end
return taken
`;

/**
 * A committed user message is the receipt for these entry ids. A host can
 * die between committing and acknowledging a drain. Its lease may already
 * have lapsed into the waiting list, or a later drain, by the time it
 * retries. Remove only the committed ids and preserve the order and lease of
 * every other entry. A run on the Go engine never drained its entries, so
 * the taken tombstones that make append idempotent are written here too.
 *
 * KEYS[1] = queue; KEYS[2] = drained batches; KEYS[3] = taken ids;
 * ARGV[1] = ttl; ARGV[2..] = entry ids
 */
const CONFIRM_SCRIPT = `${LUA_HELPERS}
local written = {}
for i = 2, #ARGV do
  written[ARGV[i]] = true
  redis.call('SADD', KEYS[3], ARGV[i])
end
redis.call('EXPIRE', KEYS[3], ARGV[1])
for _, item in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do
  if written[header(item)] then redis.call('LREM', KEYS[1], 1, item) end
end
local batches = redis.call('HGETALL', KEYS[2])
for i = 1, #batches, 2 do
  local expiry, items = splitBatch(batches[i + 1])
  local kept = {}
  for _, item in ipairs(items) do
    if not written[header(item)] then table.insert(kept, item) end
  end
  if #kept == 0 then
    redis.call('HDEL', KEYS[2], batches[i])
  elseif #kept < #items then
    redis.call('HSET', KEYS[2], batches[i], joinBatch(expiry, kept))
  end
end
return 1
`;

/**
 * Settles part or all of a drained batch: the listed entries go back to the
 * head of the queue in order, behind the given run or unbound; the batch keeps
 * the rest, or is gone once nothing is left. An empty list acknowledges the
 * whole batch (delivered).
 *
 * KEYS[1] = queue; KEYS[2] = drained batches; ARGV[1] = drain id; ARGV[2] = ttl;
 * ARGV[3] = operation id to wait behind, or empty; ARGV[4..] = entry ids to return
 */
const SETTLE_SCRIPT = `${LUA_HELPERS}
local batch = redis.call('HGET', KEYS[2], ARGV[1])
if not batch then return 0 end
local back = {}
for i = 4, #ARGV do back[ARGV[i]] = true end
local expiry, items = splitBatch(batch)
local returned = {}
local kept = {}
for _, item in ipairs(items) do
  local id = header(item)
  if #ARGV >= 4 and back[id] then table.insert(returned, item) else table.insert(kept, item) end
end
if #returned > 0 then
  pushFront(KEYS[1], returned, ARGV[3] ~= '' and ARGV[3] or nil)
  redis.call('EXPIRE', KEYS[1], ARGV[2])
end
if #ARGV < 4 or #kept == 0 then
  redis.call('HDEL', KEYS[2], ARGV[1])
else
  redis.call('HSET', KEYS[2], ARGV[1], joinBatch(expiry, kept))
end
return #returned
`;

const RENEW_SCRIPT = `${LUA_HELPERS}
local batch = redis.call('HGET', KEYS[1], ARGV[1])
if not batch then return 0 end
local _, items = splitBatch(batch)
redis.call('HSET', KEYS[1], ARGV[1], joinBatch(tonumber(ARGV[2]), items))
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 1
`;

const keyOf = (scope: SteerQueueScope) =>
  RedisKeys.agentSteer.followUps(scope.userId, scope.topicId, scope.threadId);

const takenKeyOf = (scope: SteerQueueScope) =>
  RedisKeys.agentSteer.takenFollowUps(scope.userId, scope.topicId, scope.threadId);

const drainedKeyOf = (scope: SteerQueueScope) =>
  RedisKeys.agentSteer.drainedFollowUps(scope.userId, scope.topicId, scope.threadId);

/** The operation an item waits behind, from its header. */
const behindOf = (item: string) => {
  const head = item.slice(0, Math.max(item.indexOf('\n'), 0));
  const tab = head.indexOf('\t');
  return tab < 0 ? undefined : head.slice(tab + 1);
};

const parseEntries = <T extends SteerQueueEntry>(raw: unknown): T[] => {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((item) => {
    if (typeof item !== 'string') return [];
    const nl = item.indexOf('\n');
    if (nl < 0) return [];
    try {
      return [JSON.parse(item.slice(nl + 1)) as T];
    } catch {
      return [];
    }
  });
};

/**
 * Follow-ups a user queued behind a running turn, held server-side so the
 * runtime can start the next turn without a round trip through the client.
 * Each entry is bound to the run it was queued behind, and only that run (or,
 * once returned unbound, the next run on the surface) takes it.
 *
 * Draining is two-phase: `drain` moves entries into a batch that stays in Redis
 * until `settle` acknowledges it or returns entries from it. A batch nobody
 * settles goes back to the queue when its lease lapses, so a crash, a lost
 * response or an outage between the two never loses an accepted follow-up.
 *
 * `append` returns `notStored` when it took back a write whose command failed —
 * definitely not stored, so the client sends the message itself, as it did
 * before this queue — and `undefined` without a Redis client. Redis is a
 * deployment requirement, so that is an outage, where the state is unknown.
 */
export const steerQueue = {
  /** Whether there is a Redis to queue in: not on a deployment without one, nor while it is away. */
  async isAvailable(): Promise<boolean> {
    return !!(await getPatientClient());
  },

  /**
   * Adds an entry at the tail, waiting behind `operationId`. Retrying with an
   * entry id that is already queued is a no-op.
   *
   * @returns the queue length, `'full'` at {@link STEER_QUEUE_MAX_ENTRIES},
   * `'taken'` when a drain already took this entry id (a retry of a write that
   * landed), or `undefined` when it was not stored (no Redis, or a failed
   * command that was taken back)
   * @throws {SteerQueueWriteUnknownError} when the command failed and taking
   * the entry back did not prove it absent (the take-back failed, or found
   * nothing because a drain may already have taken it)
   */
  async append(scope: SteerQueueScope, entry: SteerQueueEntry, operationId: string) {
    const redis = await getClient();
    if (!redis) return;

    const key = keyOf(scope);
    try {
      const length = await redis.eval<number>(
        APPEND_SCRIPT,
        3,
        key,
        takenKeyOf(scope),
        drainedKeyOf(scope),
        entry.id,
        encode(entry, operationId),
        QUEUE_TTL_SECONDS,
        STEER_QUEUE_MAX_ENTRIES,
      );
      if (Number(length) === -2) return 'taken' as const;
      return Number(length) < 0 ? ('full' as const) : Number(length);
    } catch (error) {
      // A timed-out command may still have committed. Take the entry back
      // through the same client (a fresh one is behind the open circuit) so
      // "not stored" holds before the client is told to send directly.
      let removed: number;
      try {
        removed = Number(await redis.eval<number>(REMOVE_SCRIPT, 1, key, entry.id));
      } catch {
        throw new SteerQueueWriteUnknownError(error);
      }
      // Nothing to take back: the write never landed, or a drain already took
      // it and may be starting it. Only a removal proves "not stored".
      if (removed === 0) throw new SteerQueueWriteUnknownError(error);
      return 'notStored' as const;
    }
  },

  /**
   * Hands entries a run accepted but never used back to the head of the queue, in
   * order, waiting behind `operationId`. They were counted when they were accepted,
   * so the bound does not apply. Repeating it is a no-op.
   *
   * @throws when Redis is unavailable
   */
  async prepend(
    scope: SteerQueueScope,
    entries: SteerQueueEntry[],
    operationId: string,
  ): Promise<void> {
    if (!entries.length) return;
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('return follow-ups');

    await redis.eval(
      PREPEND_SCRIPT,
      3,
      keyOf(scope),
      takenKeyOf(scope),
      drainedKeyOf(scope),
      QUEUE_TTL_SECONDS,
      ...entries.map((entry) => encode(entry, operationId)),
    );
  },

  /**
   * Moves the entries `operationId` owns — queued behind it, unbound, or
   * behind one of `endedOperationIds` (runs the caller confirmed ended) — into
   * a drained batch under `drainId`, and returns them oldest first. Join-only
   * entries it holds come too unless `joinOnly` is false; one held by another
   * run never does. Entries behind any other run stay queued. The caller must
   * `settle` the batch; a retry with the same `drainId` reads the same batch
   * back.
   *
   * @throws when Redis is unavailable — an outage is not an empty queue; the
   * entries stay, and a later run on the surface takes them
   */
  async drain<T extends SteerQueueEntry>(
    scope: SteerQueueScope,
    operationId: string,
    endedOperationIds: string[],
    drainId: string,
    { joinOnly = true }: { joinOnly?: boolean } = {},
  ): Promise<T[]> {
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('drain queued follow-ups');

    return parseEntries<T>(
      await redis.eval<unknown>(
        DRAIN_SCRIPT,
        3,
        keyOf(scope),
        takenKeyOf(scope),
        drainedKeyOf(scope),
        operationId,
        drainId,
        Date.now(),
        PROCESSING_LEASE_MS,
        QUEUE_TTL_SECONDS,
        joinOnly ? '1' : '0',
        ...endedOperationIds,
      ),
    );
  },

  async confirmWritten(scope: SteerQueueScope, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('acknowledge written follow-ups');
    await redis.eval(
      CONFIRM_SCRIPT,
      3,
      keyOf(scope),
      drainedKeyOf(scope),
      takenKeyOf(scope),
      QUEUE_TTL_SECONDS,
      ...ids,
    );
  },

  /**
   * Settles a drained batch: `returnIds` go back to the head of the queue; with
   * none, the whole batch is acknowledged as delivered. They wait behind
   * `operationId` when it is still running, and are unbound otherwise (a
   * join-only entry stays held by its run either way).
   *
   * @throws when Redis is unavailable — the batch then stays and goes back to
   * the queue on its own once its lease lapses
   */
  async settle(
    scope: SteerQueueScope,
    drainId: string,
    returnIds: string[] = [],
    operationId = '',
  ): Promise<void> {
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('settle queued follow-ups');

    await redis.eval(
      SETTLE_SCRIPT,
      2,
      keyOf(scope),
      drainedKeyOf(scope),
      drainId,
      QUEUE_TTL_SECONDS,
      operationId,
      ...returnIds,
    );
  },

  /**
   * Extends a drained batch's lease, for a delivery the run is still holding
   * (a message sent into a live agent session it has not picked up yet).
   *
   * @returns false when the batch is gone (settled, or already lapsed back)
   * @throws when Redis is unavailable — the lease then lapses as usual
   */
  async renew(scope: SteerQueueScope, drainId: string): Promise<boolean> {
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('renew queued follow-ups');

    const renewed = await redis.eval<unknown>(
      RENEW_SCRIPT,
      1,
      drainedKeyOf(scope),
      drainId,
      Date.now() + PROCESSING_LEASE_MS,
      QUEUE_TTL_SECONDS,
    );
    return Number(renewed) === 1;
  },

  /**
   * Records a follow-up a heterogeneous run took into its live session, until
   * the agent picks it up (see {@link RedisKeys.agentSteer.heteroDeliveries}).
   */
  async putHeteroDelivery(operationId: string, messageId: string, delivery: unknown) {
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('record a delivered follow-up');

    const key = RedisKeys.agentSteer.heteroDeliveries(operationId);
    await redis.hset(key, messageId, JSON.stringify(delivery));
    await redis.expire(key, QUEUE_TTL_SECONDS);
  },

  /** The deliveries a heterogeneous run still holds, by user message id. */
  async listHeteroDeliveries<T>(operationId: string): Promise<Record<string, T>> {
    // Empty would be wrong: the run would renew none of the leases it holds, and the
    // lapsed ones would be delivered a second time.
    const redis = await getPatientClient();
    if (!redis) throw new SteerQueueUnavailableError('read delivered follow-ups');

    const raw = (await redis.hgetall(RedisKeys.agentSteer.heteroDeliveries(operationId))) ?? {};
    return Object.fromEntries(
      Object.entries(raw).map(([id, value]) => [id, JSON.parse(String(value)) as T]),
    );
  },

  /** Drops a delivery record once it is settled. */
  async removeHeteroDelivery(operationId: string, messageId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('settle a delivered follow-up');

    await redis.hdel(RedisKeys.agentSteer.heteroDeliveries(operationId), messageId);
  },

  /**
   * The runs the waiting entries are bound to (unbound and join-only ones
   * excluded), so a caller can tell which of them ended. `total` also counts entries in drained
   * batches, so a lapsed one is still drained back. Zero when nothing waits.
   *
   * @throws when Redis is unavailable, like {@link steerQueue.drain}
   */
  async boundOperations(
    scope: SteerQueueScope,
  ): Promise<{ operationIds: string[]; total: number }> {
    // Read-only, on the patient connection so a stall does not fail the run-end hand-back.
    // It throws without Redis rather than answer "nothing waits".
    const redis = await getPatientClient();
    if (!redis) throw new SteerQueueUnavailableError('read queued follow-ups');

    const raw = await redis.eval<unknown>(LIST_SCRIPT, 1, keyOf(scope));
    const items = Array.isArray(raw)
      ? raw.filter((item): item is string => typeof item === 'string')
      : [];
    const operationIds = new Set<string>();
    for (const item of items) {
      const behind = behindOf(item);
      if (behind && behind !== UNBOUND && !behind.startsWith(HELD)) operationIds.add(behind);
    }
    const drained = Number(
      await redis.eval<number>(`${LUA_HELPERS}\nreturn inFlight(KEYS[1])`, 1, drainedKeyOf(scope)),
    );
    return { operationIds: [...operationIds], total: items.length + drained };
  },

  /**
   * Marks `operationId` as past its last queue read. A run seals itself before
   * that read and unseals when the read took an entry in; a writer checks
   * {@link steerQueue.isSealed} after its append, so an entry appended after
   * the read is always taken back by its writer.
   *
   * @throws when Redis is unavailable
   */
  async seal(operationId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('seal a run');

    await redis.set(RedisKeys.agentSteer.sealedRun(operationId), '1', {
      px: QUEUE_TTL_SECONDS * 1000,
    });
  },

  /** Undoes {@link steerQueue.seal}: the run reads its queue again. */
  async unseal(operationId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) throw new SteerQueueUnavailableError('unseal a run');

    await redis.del(RedisKeys.agentSteer.sealedRun(operationId));
  },

  /**
   * Whether `operationId` is past its last queue read (see
   * {@link steerQueue.seal}); `undefined` without Redis.
   */
  async isSealed(operationId: string): Promise<boolean | undefined> {
    const redis = await getReadClient();
    if (!redis) return;

    return (await redis.get(RedisKeys.agentSteer.sealedRun(operationId))) !== null;
  },

  /** Number of entries `operationId` would take; `0` without Redis. */
  async length(scope: SteerQueueScope, operationId: string): Promise<number> {
    const redis = await getReadClient();
    if (!redis) return 0;

    return Number(
      await redis.eval<number>(
        LENGTH_SCRIPT,
        2,
        keyOf(scope),
        drainedKeyOf(scope),
        operationId,
        Date.now(),
      ),
    );
  },

  /**
   * The entries `operationId` would take, in the order a drain would take
   * them (a lapsed batch's first), without taking them; `[]` without Redis.
   */
  async peek<T extends SteerQueueEntry>(
    scope: SteerQueueScope,
    operationId: string,
    endedOperationIds: string[] = [],
  ): Promise<T[]> {
    const redis = await getReadClient();
    if (!redis) return [];

    return parseEntries<T>(
      await redis.eval<unknown>(
        PEEK_SCRIPT,
        2,
        keyOf(scope),
        drainedKeyOf(scope),
        operationId,
        Date.now(),
        ...endedOperationIds,
      ),
    );
  },

  /** Every waiting entry on the surface, oldest first. */
  async list<T extends SteerQueueEntry>(scope: SteerQueueScope): Promise<T[]> {
    const redis = await getReadClient();
    if (!redis) return [];

    return parseEntries<T>(await redis.eval<unknown>(LIST_SCRIPT, 1, keyOf(scope)));
  },

  /**
   * The entries not delivered yet, read atomically: `waiting` ones, and
   * `delivering` ones a drain took that are not settled — on their way into a
   * run, or back to the queue should that fail. A lapsed batch is returned to
   * the queue first.
   *
   * @throws when Redis is unavailable — an outage is not an empty queue
   */
  async snapshot<T extends SteerQueueEntry>(
    scope: SteerQueueScope,
  ): Promise<{ delivering: T[]; waiting: T[] }> {
    // Empty would tell the client its follow-ups were delivered. The script's one write — a
    // lapsed batch back to the queue — is what any later read or drain does, so a timeout
    // that still lands, or a read on another connection, changes nothing.
    const redis = await getPatientClient();
    if (!redis) throw new SteerQueueUnavailableError('read queued follow-ups');

    const raw = await redis.eval<unknown>(
      SNAPSHOT_SCRIPT,
      2,
      keyOf(scope),
      drainedKeyOf(scope),
      Date.now(),
    );
    const [waiting, delivering] = Array.isArray(raw) ? raw : [];
    return { delivering: parseEntries<T>(delivering), waiting: parseEntries<T>(waiting) };
  },

  /**
   * Where one entry is (see {@link SteerQueueEntryState}); with `remove`, takes
   * it out in the same step when it is still waiting. `undefined` without Redis:
   * then nothing about it is known.
   */
  async entryState(
    scope: SteerQueueScope,
    id: string,
    options?: { remove?: boolean },
  ): Promise<SteerQueueEntryState | undefined> {
    // Peeking reads through an open circuit: without an answer the caller can only
    // fail (a retried append cannot tell stored from not). Removing writes, so it
    // stays behind the circuit.
    const redis = await (options?.remove ? getClient() : getPatientClient());
    if (!redis) return;

    return (await redis.eval<string>(
      ENTRY_STATE_SCRIPT,
      3,
      keyOf(scope),
      takenKeyOf(scope),
      drainedKeyOf(scope),
      id,
      options?.remove ? 'remove' : 'peek',
      Date.now(),
    )) as SteerQueueEntryState;
  },

  /**
   * Removes one entry by id.
   *
   * @returns `true` when this call removed it — `false` when it was never
   * there or a drain already took it
   */
  async remove(scope: SteerQueueScope, id: string): Promise<boolean> {
    const redis = await getClient();
    if (!redis) return false;

    return Number(await redis.eval<number>(REMOVE_SCRIPT, 1, keyOf(scope), id)) > 0;
  },
};
