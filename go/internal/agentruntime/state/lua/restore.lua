-- owner, group, request, epoch, crashes
if redis.call("EXISTS", head) == 1 then return {"exists"} end
redis.call("UNLINK", parts, inbox, steers, events)
redis.call("HSET", parts, "start", ARGV[3], "lost", "1")
-- Nobody knows whether it had objects.
set("phase", "running", "owner", ARGV[1], "group", ARGV[2], "epoch", ARGV[4], "rev", 0,
  "accepted", 0, "seen", 0, "createdAt", now, "crashes", ARGV[5], "size", #ARGV[3], "objects", 1)
wake(now)
return {"ok"}
