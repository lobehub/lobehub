-- id, token, epoch, lease, draining
if not owned(ARGV[2], ARGV[3]) then return {"stale"} end
set("leaseUntil", now + ARGV[4])
if ARGV[5] == "1" then set("draining", "1") end
wake(now + ARGV[4])
return {"ok", number("accepted")}
