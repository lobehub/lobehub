-- take: lease / ack: event / retry: delay / later: delay, event
-- deliveries counts those of the first event. One that went to the back keeps
-- its count in a field of its own until it is first again.
local function waiting(event) return "deliveries:" .. redis.sha1hex(event) end
local function advance()
  redis.call("HDEL", head, "deliveries")
  local event = redis.call("LINDEX", events, 0)
  local count = event and redis.call("HGET", head, waiting(event))
  if count then
    set("deliveries", count)
    redis.call("HDEL", head, waiting(event))
  end
end
-- Whether all that is left of the turn can go.
local function over() return get("phase") == "finished" and get("objects") or get("phase") == "finished" and "0" end
if ARGV[1] == "take" then
  if (due(head, "outbox") or now + 1) > now then return {"busy"} end
  local event = redis.call("LINDEX", events, 0)
  if not event then
    if over() then
      -- Somebody else does it when this worker does not.
      remind(head, "outbox", now + ARGV[2])
      return {"over", over()}
    end
    dismiss(head, "outbox")
    return {"busy"}
  end
  remind(head, "outbox", now + ARGV[2])
  return {"ok", event, redis.call("HINCRBY", head, "deliveries", 1)}
end
if ARGV[1] == "retry" then
  still(head, "outbox", now + ARGV[2])
  return {"ok"}
end
-- Those behind it go first, if there are any.
if ARGV[1] == "later" then
  local wait = tonumber(ARGV[2])
  if redis.call("LLEN", events) > 1 and redis.call("LINDEX", events, 0) == ARGV[3] then
    set(waiting(ARGV[3]), number("deliveries"))
    redis.call("RPUSH", events, redis.call("LPOP", events))
    advance()
    wait = math.min(wait, 1000)
  end
  still(head, "outbox", now + wait)
  return {"ok"}
end
-- A late second answer must not remove the event behind this one.
if redis.call("LINDEX", events, 0) == ARGV[2] then
  redis.call("LPOP", events)
  advance()
  still(head, "outbox", now)
end
if redis.call("LLEN", events) == 0 then
  if over() then
    remind(head, "outbox", now + 60000)
    return {"over", over()}
  end
  dismiss(head, "outbox")
end
return {"ok"}
