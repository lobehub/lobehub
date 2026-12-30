-- token, epoch, lease, draining
if not owned(ARGV[1], ARGV[2]) then return {"stale"} end
set("leaseUntil", now + ARGV[3])
if ARGV[4] == "1" then set("draining", "1") end
wake(now + ARGV[3])
return {"ok", number("accepted")}
