-- id, owner, group, request, epoch, crashes, channel
if redis.call("EXISTS", head) == 1 then return {"exists"} end
redis.call("UNLINK", parts, inbox, steers, events)
redis.call("HSET", parts, "start", ARGV[4], "lost", "1")
set("phase", "running", "owner", ARGV[2], "group", ARGV[3], "epoch", ARGV[5], "rev", 0,
  "accepted", 0, "seen", 0, "createdAt", now, "crashes", ARGV[6])
redis.call("HSET", index, id, ARGV[3])
wake(now)
redis.call("PUBLISH", ARGV[7], id)
return {"ok"}
