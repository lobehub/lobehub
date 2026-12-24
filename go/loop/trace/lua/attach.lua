-- id, event, result, about: adds a result that arrived late. Once the record is
-- gone, about says where the snapshot is, and the result gets a record again.
if not has("about") then
  if ARGV[4] == "" then return 2 end
  set("about", ARGV[4], "purging", 1, "written", 0)
end
if has("retired") then return 0 end
local place = get("named:" .. ARGV[2])
if place then return get("result:" .. place) == ARGV[3] and 1 or -1 end
local n = redis.call("HINCRBY", record, "attached", 1)
set("named:" .. ARGV[2], n, "event:" .. n, ARGV[2], "result:" .. n, ARGV[3])
if has("closed") and not has("purging") then redis.call("ZADD", due, "LT", now, id) end
if has("written") then
  redis.call("ZADD", ended, now, id)
  redis.call("ZADD", final, now, id)
end
return 1
