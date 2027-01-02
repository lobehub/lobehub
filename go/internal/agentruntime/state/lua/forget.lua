-- token, epoch. Gives up a state that cannot be read. The request has what the end
-- of the turn needs, and is always here. Signals stay.
if not owned(ARGV[1], ARGV[2]) then return {"stale"} end
local start = redis.call("HGET", parts, "start")
if not start then return {"stale"} end
redis.call("UNLINK", parts)
redis.call("HSET", parts, "start", start, "lost", "1")
set("phase", "running", "size", #start)
return {"ok"}
