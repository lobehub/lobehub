-- id, owner, group, request, limit, channel, catalog
if redis.call("EXISTS", head) == 1 then
  if get("owner") ~= ARGV[2] then return {"conflict"} end
  return {"duplicate"}
end
if redis.call("HLEN", index) >= tonumber(ARGV[5]) then return {"full"} end
redis.call("HSET", parts, "start", ARGV[4])
set("phase", "queued", "owner", ARGV[2], "group", ARGV[3], "epoch", 0, "rev", 0,
  "accepted", 0, "seen", 0, "createdAt", now)
if ARGV[7] ~= "" then set("catalog", ARGV[7]) end
redis.call("HSET", index, id, ARGV[3])
wake(now)
redis.call("PUBLISH", ARGV[6], id)
return {"ok"}
