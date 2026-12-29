-- retry: removes a turn whose end the host has confirmed. With a time, somebody
-- has to do so later.
if redis.call("EXISTS", head) == 0 then
  redis.call("UNLINK", parts, inbox, steers, events)
  return {"ok"}
end
if get("phase") ~= "finished" or redis.call("LLEN", events) > 0 then return {"busy"} end
if tonumber(ARGV[1]) > 0 and redis.call("HINCRBY", head, "uncleared", 1) < 5 then
  remind(head, "outbox", now + ARGV[1])
  return {"later"}
end
dismiss(head, "due")
dismiss(head, "outbox")
redis.call("UNLINK", head, parts, inbox, steers, events)
return {"ok"}
