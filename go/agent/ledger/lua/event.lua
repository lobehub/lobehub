-- id, take: lease / ack: event / retry: delay / later: delay, event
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
if ARGV[2] == "take" then
  local score = redis.call("ZSCORE", outbox, id)
  if not score or tonumber(score) > now then return {"busy"} end
  local event = redis.call("LINDEX", events, 0)
  if not event then
    redis.call("ZREM", outbox, id)
    return {"busy"}
  end
  redis.call("ZADD", outbox, now + ARGV[3], id)
  return {"ok", event, redis.call("HINCRBY", head, "deliveries", 1)}
end
if ARGV[2] == "retry" then
  redis.call("ZADD", outbox, "XX", now + ARGV[3], id)
  return {"ok"}
end
-- Those behind it go first, if there are any.
if ARGV[2] == "later" then
  local wait = tonumber(ARGV[3])
  if redis.call("LLEN", events) > 1 and redis.call("LINDEX", events, 0) == ARGV[4] then
    set(waiting(ARGV[4]), number("deliveries"))
    redis.call("RPUSH", events, redis.call("LPOP", events))
    advance()
    wait = math.min(wait, 1000)
  end
  redis.call("ZADD", outbox, "XX", now + wait, id)
  return {"ok"}
end
-- A late second answer must not remove the event behind this one.
if redis.call("LINDEX", events, 0) == ARGV[3] then
  redis.call("LPOP", events)
  advance()
  redis.call("ZADD", outbox, "XX", now, id)
end
if redis.call("LLEN", events) == 0 then
  redis.call("ZREM", outbox, id)
  if get("phase") == "finished" then redis.call("UNLINK", head, inbox, steers) end
end
return {"ok"}
