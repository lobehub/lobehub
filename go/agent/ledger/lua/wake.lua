-- id, epoch, rev, channel. Has a worker look at a turn that waits, unless it
-- changed since the caller read it.
if get("phase") ~= "parked" or get("epoch") ~= ARGV[2] or get("rev") ~= ARGV[3] or number("leaseUntil") > now then return {"busy"} end
local at = redis.call("ZSCORE", due, id)
if at and tonumber(at) <= now then return {"busy"} end
wake(now)
redis.call("PUBLISH", ARGV[4], id)
return {"ok"}
