-- token, epoch, waits: the owner lives, but its work on the turn failed in a way
-- that will probably fail again.
if not owned(ARGV[1], ARGV[2]) then return {"stale"} end
set("token", "", "leaseUntil", 0, "worker", "", "orphan", 1)
if blame(ARGV[3]) == 0 then wake(now) end
return {"ok", number("crashes")}
