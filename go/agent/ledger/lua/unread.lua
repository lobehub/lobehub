-- token, epoch: gives back a turn whose state could not be read this time.
-- Returns how often that happened in a row.
if not owned(ARGV[1], ARGV[2]) then return {"stale"} end
local times = redis.call("HINCRBY", head, "unread", 1)
set("token", "", "leaseUntil", 0, "worker", "")
if number("stop") > number("seen") then wake(now)
else wake(now + math.min(60000, 1000 * 2 ^ math.min(times - 1, 10))) end
return {"ok", times}
