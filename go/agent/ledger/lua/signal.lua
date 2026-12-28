-- id, signal ID, digest, body, kind, subject, queued, limit, client or grant,
-- new grant, channel, batch, size of the batch
local signal, digest, body, kind, subject = ARGV[2], ARGV[3], ARGV[4], ARGV[5], ARGV[6]
local phase = get("phase")
if not phase then return {"missing"} end

local function seqOf(receipt) return tonumber(string.match(receipt, "^(%d+):")) end
local function same(receipt) return string.match(receipt, "^%d+:(.*)$") == digest end

local prior = redis.call("HGET", inbox, "id:" .. signal)
if prior then
  if not same(prior) then return {"conflict", "signal", seqOf(prior)} end
  return {"duplicate", seqOf(prior)}
end

-- A browser asks to run a tool. One of them wins, and may ask again.
if kind == "claim" then
  if phase == "sealed" then return {"sealed"} end
  if phase == "finished" then return {"ended"} end
  if redis.call("HGET", inbox, "open:" .. subject) ~= "client" then return {"conflict", "closed"} end
  local holder = redis.call("HGET", inbox, "holder:" .. subject)
  if holder and holder ~= ARGV[9] then return {"conflict", "claimed"} end
  if holder then return {"duplicate", 0, redis.call("HGET", inbox, "grant:" .. subject)} end
  redis.call("HSET", inbox, "holder:" .. subject, ARGV[9], "grant:" .. subject, ARGV[10])
  return {"ok", 0, ARGV[10]}
end

-- An action is decided once and a dispatch has one result, whatever the ID of
-- the signal that brings it.
local batch, size = ARGV[12], tonumber(ARGV[13])
local void = batch ~= "" and redis.call("HEXISTS", inbox, "void:" .. batch) == 1
local once = (kind == "decision" and "decision:" .. subject) or (kind == "result" and "result:" .. subject)
if once then
  local first = redis.call("HGET", inbox, once)
  if first then
    if same(first) then return {"duplicate", seqOf(first)} end
    -- Decisions made together count once all of them arrived. Whoever sent some
    -- of them and had another refused gave up, so the calls are open again.
    local other = redis.call("HGET", inbox, "batch:" .. subject)
    if not other or other == batch or tonumber(redis.call("HGET", inbox, "missing:" .. other)) <= 0 then
      redis.call("HSETNX", inbox, "disputed:" .. subject, body)
      return {"conflict", once}
    end
    -- One that gave up itself takes nothing away from the other.
    if not void then redis.call("HSET", inbox, "void:" .. other, 1) end
  end
  if void then return {"conflict", "batch"} end
end
if phase == "sealed" then return {"sealed"} end
if phase == "finished" then return {"ended"} end
if kind == "result" then
  local grant = redis.call("HGET", inbox, "grant:" .. subject)
  if grant and grant ~= ARGV[9] then return {"conflict", "grant"} end
end

if kind == "steer" then
  if redis.call("HEXISTS", steers, subject) == 1 then return {"conflict", "withdrawn"} end
  if number("waiting") + tonumber(ARGV[7]) >= tonumber(ARGV[8]) then return {"full"} end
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

local seq = number("accepted") + 1
if kind == "steer" then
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
if kind == "stop" or kind == "decision" or kind == "result" or kind == "input" or kind == "ready" or kind == "switch" then
  set("wake", seq)
  if phase == "parked" then wake(now) end
end
redis.call("PUBLISH", ARGV[11], id)
return {"ok", seq}
