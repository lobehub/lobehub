-- signal ID, digest, body, kind, subject, queued, limit, client or grant, new
-- grant, batch, size of the batch, mode, room for waiting messages, size of the
-- body before it was compressed
--
-- The mode is "objects" when the body names some, and "ask" without a body to hear
-- whether the turn wants it. Then objects may follow, which are the turn's.
local signal, digest, body, kind, subject = ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5]
local phase, ask = get("phase"), ARGV[12] == "ask"
local function wanted()
  if kind ~= "steer" then set("objects", 1) end
  return {"wanted"}
end
if not phase then return {"missing"} end

local function seqOf(receipt) return tonumber(string.match(receipt, "^(%d+):")) end
local function same(receipt) return string.match(receipt, "^%d+:(.*)$") == digest end

local prior = redis.call("HGET", inbox, "id:" .. signal)
if prior then
  if not same(prior) then return {"conflict", "signal", seqOf(prior)} end
  repeated()
  return {"duplicate", seqOf(prior)}
end

-- A browser asks to run a tool. One of them wins, and may ask again.
if kind == "claim" then
  if phase == "sealed" then return {"sealed"} end
  if phase == "finished" then return {"ended"} end
  if redis.call("HGET", inbox, "open:" .. subject) ~= "client" then return {"conflict", "closed"} end
  local holder = redis.call("HGET", inbox, "holder:" .. subject)
  if holder and holder ~= ARGV[8] then return {"conflict", "claimed"} end
  if holder then return {"duplicate", 0, redis.call("HGET", inbox, "grant:" .. subject)} end
  redis.call("HSET", inbox, "holder:" .. subject, ARGV[8], "grant:" .. subject, ARGV[9])
  return {"ok", 0, ARGV[9]}
end

-- An action is decided once and a dispatch has one result, whatever the ID of
-- the signal that brings it.
local batch, size = ARGV[10], tonumber(ARGV[11])
local void = batch ~= "" and redis.call("HEXISTS", inbox, "void:" .. batch) == 1
local once = (kind == "decision" and "decision:" .. subject) or (kind == "result" and "result:" .. subject)
if once then
  local first = redis.call("HGET", inbox, once)
  if first then
    if same(first) then
      repeated()
      return {"duplicate", seqOf(first)}
    end
    -- Decisions made together count once all of them arrived. Whoever sent some
    -- of them and had another refused gave up, so the calls are open again.
    local other = redis.call("HGET", inbox, "batch:" .. subject)
    if not other or other == batch or tonumber(redis.call("HGET", inbox, "missing:" .. other)) <= 0 then
      if ask and phase ~= "finished" and redis.call("HEXISTS", inbox, "disputed:" .. subject) == 0 then return wanted() end
      if not ask then redis.call("HSETNX", inbox, "disputed:" .. subject, body) end
      return {"conflict", once}
    end
    -- One that gave up itself takes nothing away from the other.
    if not void and not ask then redis.call("HSET", inbox, "void:" .. other, 1) end
  end
  if void then return {"conflict", "batch"} end
end
if phase == "sealed" then return {"sealed"} end
if phase == "finished" then return {"ended"} end
if kind == "result" then
  local grant = redis.call("HGET", inbox, "grant:" .. subject)
  if grant and grant ~= ARGV[8] then return {"conflict", "grant"} end
end

if kind == "steer" then
  if redis.call("HEXISTS", steers, subject) == 1 then return {"conflict", "withdrawn"} end
  if number("waiting") + tonumber(ARGV[6]) >= tonumber(ARGV[7]) then return {"full"} end
  local taken = tonumber(ARGV[14])
  for _, state in ipairs(redis.call("HVALS", steers)) do
    local other = string.match(state, "^p(%d+)$")
    if other then taken = taken + tonumber(redis.call("HGET", inbox, "room:" .. other) or "0") end
  end
  if taken > tonumber(ARGV[13]) then return {"full"} end
elseif kind == "early" then
  if redis.call("HGET", steers, subject) == "withdrawn" then return {"conflict", "withdrawn"} end
elseif kind == "withdraw" then
  local state = redis.call("HGET", steers, subject)
  if state == "adopted" then return {"conflict", "adopted"} end
  if state and string.sub(state, 1, 1) == "p" then
    redis.call("HINCRBY", head, "waiting", -1)
    redis.call("HDEL", inbox, "n:" .. string.sub(state, 2))
  end
end

if ask then return wanted() end
local seq = number("accepted") + 1
if kind == "steer" then
  redis.call("HSET", inbox, "room:" .. seq, ARGV[14])
  redis.call("HSET", steers, subject, "p" .. seq)
  redis.call("HINCRBY", head, "waiting", 1)
elseif kind == "withdraw" then
  redis.call("HSET", steers, subject, "withdrawn")
end
redis.call("HSET", inbox, "n:" .. seq, body, "id:" .. signal, seq .. ":" .. digest)
if once then redis.call("HSET", inbox, once, seq .. ":" .. digest) end
if kind == "decision" then
  redis.call("HDEL", inbox, "batch:" .. subject)
  if batch ~= "" then
    redis.call("HSETNX", inbox, "missing:" .. batch, size)
    redis.call("HINCRBY", inbox, "missing:" .. batch, -1)
    redis.call("HSET", inbox, "batch:" .. subject, batch)
  end
end
set("accepted", seq)
if ARGV[12] == "objects" then set("objects", 1) end
if kind == "stop" then
  set("stop", seq)
  -- Also when the turn waits to be tried again.
  if number("leaseUntil") <= now and (due(head, "due") or 0) > now then wake(now) end
end
if kind == "stop" or kind == "decision" or kind == "result" or kind == "input" or kind == "ready" or kind == "switch" then
  set("wake", seq)
  if phase == "parked" then wake(now) end
end
return {"ok", seq}
