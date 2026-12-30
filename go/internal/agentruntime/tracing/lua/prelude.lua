-- The keys are those of ledger.TraceKeys, and the record of the turn. The record
-- of a trace has the fields about, epoch, received, gap, bytes, steps, end and
-- endedAt from the engine, when it is due on each list, see the agenda package,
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
local record, queue, head = KEYS[1], KEYS[2], KEYS[3]
local function get(field) return redis.call("HGET", record, field) end
local function number(field) return tonumber(get(field) or "0") end
local function has(field) return redis.call("HEXISTS", record, field) == 1 end
local function set(...) redis.call("HSET", record, ...) end
local function later(list) return (due(record, list) or now + 1) > now end
-- The outcome counts once it is in the database. A turn whose state is gone will
-- not change any more.
local function over()
  local phase = redis.call("HGET", head, "phase")
  return not phase or phase == "finished"
end
-- A snapshot with everything in it exists.
local function complete() return has("written") and number("written") == number("attached") end
-- What nobody finishes goes by itself some day. The watchdog renews this while the
-- trace is on a list.
local function fade()
  redis.call("PEXPIRE", record, 86400000)
  redis.call("PEXPIRE", queue, 86400000)
end
-- Nothing is left to do once the recording is deleted for good.
local function forget()
  if complete() and not due(record, "expiry") then
    for _, list in ipairs({"open", "ended", "final", "upload"}) do dismiss(record, list) end
    redis.call("UNLINK", record)
  end
end
-- The turn ended without saying so, because its state was deleted.
local function seal()
  if has("end") or not has("about") or has("purging") or not over() then return 0 end
  set("end", '{"completedAt":' .. now .. ',"completionReason":"interrupted","status":"interrupted","steps":' .. number("received") .. ',"lost":true}', "endedAt", now, "gap", 1)
  for _, list in ipairs({"ended", "final", "upload"}) do remind(record, list, now) end
  dismiss(record, "open")
  fade()
  return 1
end
