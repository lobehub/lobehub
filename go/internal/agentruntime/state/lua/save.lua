-- token, epoch, nonce, rev, seen, current, phase, park, deadline, progress, size
-- of the state, whether it has objects, then six counted lists: removed fields,
-- fields and values, adopted steers, opened dispatches with their executor, events,
-- the trace
if not owned(ARGV[1], ARGV[2]) then return {"stale"} end
local rev = number("rev")
-- The reply of this very save was lost.
if get("nonce") == ARGV[3] then
  repeated()
  return {"ok", rev, number("untraced") == rev and 1 or 0}
end
if rev ~= tonumber(ARGV[4]) then return {"stale"} end
-- A decision that a newer signal could change is taken again.
if ARGV[6] == "1" and number("accepted") ~= tonumber(ARGV[5]) then return {"ahead", number("accepted")} end
-- A steer that was withdrawn meanwhile refuses the change before any of it
-- happens. The third list has them.
local at = 13
for _ = 1, 2 do at = at + 1 + tonumber(ARGV[at]) end
for i = at + 1, at + tonumber(ARGV[at]) do
  local state = redis.call("HGET", steers, ARGV[i])
  if not state or state == "withdrawn" then return {"withdrawn"} end
end
at = 13
local function list()
  local from = at + 1
  at = from + tonumber(ARGV[at])
  return from, at - 1
end
-- A removed field can be written anew by the same change.
local from, to = list()
for i = from, to do redis.call("HDEL", parts, ARGV[i]) end
from, to = list()
for i = from, to, 2 do redis.call("HSET", parts, ARGV[i], ARGV[i + 1]) end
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
-- The trace: about, gap, end, whether there is no room, then each item as its
-- step, whether it is the last of the step, and its body. It never fails a
-- change. A turn keeps 64 MiB for the uploader. 64 steps or 1 MiB go at once, and
-- so does what precedes a wait or the end. Everything else waits up to 10 seconds
-- for more.
local function record(from, to)
  if redis.call("HEXISTS", trace, "purging") == 1 then return 1 end
  if redis.call("HSETNX", trace, "about", ARGV[from]) == 1 then remind(trace, "open", now) end
  redis.call("HSET", trace, "epoch", ARGV[2])
  local bytes, steps, received = 0, 0, tonumber(redis.call("HGET", trace, "received") or "0")
  for i = from + 4, to, 3 do
    bytes = bytes + #ARGV[i + 2]
    if ARGV[i + 1] == "1" then
      steps = steps + 1
      received = math.max(received, tonumber(ARGV[i]) + 1)
    end
  end
  redis.call("HSET", trace, "received", received)
  local dropped = 0
  if ARGV[from + 3] == "1" or tonumber(redis.call("HGET", trace, "bytes") or "0") + bytes > 67108864 then
    if bytes > 0 then dropped = 1 end
    bytes, steps = 0, 0
  else
    for i = from + 4, to, 3 do
      redis.call("RPUSH", items, (ARGV[i + 1] == "1" and "e" or "p") .. ARGV[i] .. ":" .. ARGV[i + 2])
    end
  end
  if dropped == 1 or ARGV[from + 1] == "1" then redis.call("HSET", trace, "gap", 1) end
  bytes = redis.call("HINCRBY", trace, "bytes", bytes)
  steps = redis.call("HINCRBY", trace, "steps", steps)
  if ARGV[from + 2] ~= "" and redis.call("HSETNX", trace, "end", ARGV[from + 2]) == 1 then
    redis.call("HSET", trace, "endedAt", now)
    remind(trace, "ended", now)
    remind(trace, "final", now)
    dismiss(trace, "open")
  end
  if ARGV[7] ~= "" or steps >= 64 or bytes >= 1048576 then sooner(trace, "upload", now)
  elseif steps > 0 then first(trace, "upload", now + 10000) end
  if redis.call("HEXISTS", trace, "end") == 1 then
    redis.call("PEXPIRE", trace, leftover)
    redis.call("PEXPIRE", items, leftover)
  end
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
local seen = tonumber(ARGV[5])
local next = number("seen") + 1
if next <= seen then
  local waiting = {}
  for _, state in ipairs(redis.call("HVALS", steers)) do waiting[state] = true end
  for i = next, seen do
    if not waiting["p" .. i] then redis.call("HDEL", inbox, "n:" .. i) end
  end
end
rev = rev + 1
set("rev", rev, "nonce", ARGV[3], "seen", math.max(seen, next - 1), "size", ARGV[11])
if ARGV[12] == "1" then set("objects", 1) end
if ARGV[7] ~= "" then set("phase", ARGV[7], "park", ARGV[8], "deadline", ARGV[9]) end
-- Lost workers only add up while no step completes in between.
if ARGV[10] == "1" then set("crashes", 0, "blamed", "", "unread", 0) end
if untraced == 1 then set("untraced", rev) end
return {"ok", rev, untraced}
