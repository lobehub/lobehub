-- The keys are those of ledger.TraceKeys. The record of a trace has the fields
-- about, epoch, received, gap, bytes, steps, end and endedAt from the engine,
-- and from here:
--   published, revision   the newest revision
--   told                  what of gap that revision says
--   closed                set once a revision covers the end
--   attached, shipped     how many late results there are and how many of them
--                         that revision has, result:N and named:EVENT are they
--   written               how many of them the finished snapshot has
--   retired               set when the source was deleted
--   purging, recheckAt    the cleanup
-- It lasts until the snapshot has everything and the recording is deleted for
-- good. After the first deletion it only says where they are, and holds the
-- results that the snapshot does not have yet.
local record, queue, stats, due, expiry, open, ended, final, head = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6], KEYS[7], KEYS[8], KEYS[9]
local id = ARGV[1]
local t = redis.call("TIME")
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local function get(field) return redis.call("HGET", record, field) end
local function number(field) return tonumber(get(field) or "0") end
local function has(field) return redis.call("HEXISTS", record, field) == 1 end
local function score(key)
  local at = redis.call("ZSCORE", key, id)
  return at and tonumber(at)
end
local function set(...) redis.call("HSET", record, ...) end
-- The outcome counts once it is in the database. A turn whose state is gone will
-- not change any more.
local function over()
  local phase = redis.call("HGET", head, "phase")
  return not phase or phase == "finished"
end
-- A snapshot with everything in it exists.
local function complete() return has("written") and number("written") == number("attached") end
-- Nothing is left to do once the recording is deleted for good.
local function forget()
  if complete() and not score(expiry) then redis.call("UNLINK", record) end
end
-- The turn ended without saying so, because its state was deleted.
local function seal()
  if has("end") or not has("about") or has("purging") or not over() then return 0 end
  set("end", '{"completedAt":' .. now .. ',"completionReason":"interrupted","status":"interrupted","steps":' .. number("received") .. ',"lost":true}', "endedAt", now, "gap", 1)
  redis.call("ZREM", open, id)
  redis.call("ZADD", ended, now, id)
  redis.call("ZADD", final, now, id)
  redis.call("ZADD", due, now, id)
  return 1
end
