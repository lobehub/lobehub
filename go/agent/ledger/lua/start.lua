-- owner, group, catalog, size of the state, whether it has objects, then the parts
-- as fields and values. Without any it only looks for the turn.
if redis.call("EXISTS", head) == 1 then
  repeated()
  return {get("owner") == ARGV[1] and "duplicate" or "conflict"}
end
if #ARGV < 6 then return {"missing"} end
redis.call("UNLINK", parts, inbox, steers, events)
for i = 6, #ARGV, 2 do redis.call("HSET", parts, ARGV[i], ARGV[i + 1]) end
set("phase", "queued", "owner", ARGV[1], "group", ARGV[2], "epoch", 0, "rev", 0,
  "accepted", 0, "seen", 0, "createdAt", now, "size", ARGV[4])
if ARGV[3] ~= "" then set("catalog", ARGV[3]) end
if ARGV[5] == "1" then set("objects", 1) end
wake(now)
return {"ok"}
