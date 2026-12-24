-- id, token, epoch, nonce, rev, seen, current, phase, park, deadline, progress,
-- then six counted lists: fields and values, removed fields, adopted steers,
-- opened dispatches with their executor, events, the trace
if not owned(ARGV[2], ARGV[3]) then return {"stale"} end
local rev = number("rev")
-- The reply of this very save was lost.
if get("nonce") == ARGV[4] then return {"ok", rev, number("untraced") == rev and 1 or 0} end
if rev ~= tonumber(ARGV[5]) then return {"stale"} end
-- A decision that a newer signal could change is taken again.
if ARGV[7] == "1" and number("accepted") ~= tonumber(ARGV[6]) then return {"ahead", number("accepted")} end
-- A steer that was withdrawn meanwhile refuses the change before any of it
-- happens. The third list has them.
local at = 12
for _ = 1, 2 do at = at + 1 + tonumber(ARGV[at]) end
for i = at + 1, at + tonumber(ARGV[at]) do
  local state = redis.call("HGET", steers, ARGV[i])
  if not state or state == "withdrawn" then return {"withdrawn"} end
end
at = 12
local function list()
  local first = at + 1
  at = first + tonumber(ARGV[at])
  return first, at - 1
end
local from, to = list()
for i = from, to, 2 do redis.call("HSET", parts, ARGV[i], ARGV[i + 1]) end
from, to = list()
for i = from, to do redis.call("HDEL", parts, ARGV[i]) end
from, to = list()
for i = from, to do
  local state = redis.call("HGET", steers, ARGV[i])
  if state and string.sub(state, 1, 1) == "p" then
    redis.call("HINCRBY", head, "waiting", -1)
    redis.call("HDEL", inbox, "n:" .. string.sub(state, 2))
  end
  redis.call("HSET", steers, ARGV[i], "adopted")
end
from, to = list()
for i = from, to, 2 do redis.call("HSET", inbox, "open:" .. ARGV[i], ARGV[i + 1]) end
from, to = list()
for i = from, to do announce(ARGV[i]) end
-- The trace: about, gap, end, then each item as its step, whether it is the last
-- of the step, and its body. It never fails a change. A partition keeps 64 MiB
-- for the uploader. 64 steps or 1 MiB go at once, and so does what precedes a
-- wait or the end. Everything else waits up to 10 seconds for more.
local function record(first, last)
  if redis.call("HEXISTS", trace, "purging") == 1 then return 1 end
  if redis.call("HSETNX", trace, "about", ARGV[first]) == 1 then redis.call("ZADD", ongoing, now, id) end
  redis.call("HSET", trace, "epoch", ARGV[3])
  local bytes, steps, received = 0, 0, tonumber(redis.call("HGET", trace, "received") or "0")
  for i = first + 3, last, 3 do
    bytes = bytes + #ARGV[i + 2]
    if ARGV[i + 1] == "1" then
      steps = steps + 1
      received = math.max(received, tonumber(ARGV[i]) + 1)
    end
  end
  redis.call("HSET", trace, "received", received)
  local dropped = 0
  if tonumber(redis.call("HGET", traces, "bytes") or "0") + bytes > 67108864 then
    if bytes > 0 then dropped = 1 end
    bytes, steps = 0, 0
  else
    for i = first + 3, last, 3 do
      redis.call("RPUSH", items, (ARGV[i + 1] == "1" and "e" or "p") .. ARGV[i] .. ":" .. ARGV[i + 2])
    end
    redis.call("HINCRBY", traces, "bytes", bytes)
  end
  if dropped == 1 or ARGV[first + 1] == "1" then
    redis.call("HSET", trace, "gap", 1)
    redis.call("HINCRBY", traces, "gaps", 1)
  end
  bytes = redis.call("HINCRBY", trace, "bytes", bytes)
  steps = redis.call("HINCRBY", trace, "steps", steps)
  if ARGV[first + 2] ~= "" and redis.call("HSETNX", trace, "end", ARGV[first + 2]) == 1 then
    redis.call("HSET", trace, "endedAt", now)
    redis.call("ZREM", ongoing, id)
    redis.call("ZADD", ended, now, id)
    redis.call("ZADD", final, now, id)
  end
  if ARGV[8] ~= "" or steps >= 64 or bytes >= 1048576 then redis.call("ZADD", upload, "LT", now, id)
  elseif steps > 0 then redis.call("ZADD", upload, "NX", now + 10000, id) end
  return dropped
end
from, to = list()
local untraced = 0
if to >= from then
  local fine, dropped = pcall(record, from, to)
  untraced = fine and dropped or 1
end
-- The saved state covers the signals it has seen. Waiting steers stay, their
-- text is still needed.
local seen = tonumber(ARGV[6])
local first = number("seen") + 1
if first <= seen then
  local waiting = {}
  for _, state in ipairs(redis.call("HVALS", steers)) do waiting[state] = true end
  for i = first, seen do
    if not waiting["p" .. i] then redis.call("HDEL", inbox, "n:" .. i) end
  end
end
rev = rev + 1
set("rev", rev, "nonce", ARGV[4], "seen", math.max(seen, first - 1))
if ARGV[8] ~= "" then set("phase", ARGV[8], "park", ARGV[9], "deadline", ARGV[10]) end
-- Lost workers only add up while no step completes in between.
if ARGV[11] == "1" then set("crashes", 0) end
if untraced == 1 then set("untraced", rev) end
return {"ok", rev, untraced}
