-- id, take: lease / ack: event / retry: delay / later: delay, event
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
    redis.call("RPUSH", events, redis.call("LPOP", events))
    redis.call("HDEL", head, "deliveries")
    wait = math.min(wait, 1000)
  end
  redis.call("ZADD", outbox, "XX", now + wait, id)
  return {"ok"}
end
-- A late second answer must not remove the event behind this one.
if redis.call("LINDEX", events, 0) == ARGV[3] then
  redis.call("LPOP", events)
  redis.call("HDEL", head, "deliveries")
  redis.call("ZADD", outbox, "XX", now, id)
end
if redis.call("LLEN", events) == 0 then
  redis.call("ZREM", outbox, id)
  if get("phase") == "finished" then redis.call("UNLINK", head) end
end
return {"ok"}
