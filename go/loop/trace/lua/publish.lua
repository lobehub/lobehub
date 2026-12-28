-- id, token, publication, revision, gap, closes, count, bytes, steps, attached
if get("token") ~= ARGV[2] or number("leaseUntil") <= now or has("purging") then return 0 end
-- It is the same one when a late result came after the bucket was emptied.
local step = tonumber(ARGV[4]) - number("revision")
if step ~= 0 and step ~= 1 then return 0 end
local again = has("again") or score(due) ~= number("leaseUntil")
redis.call("HDEL", record, "token", "leaseUntil", "again", "failures")
set("published", ARGV[3], "revision", ARGV[4], "shipped", ARGV[10])
if ARGV[5] ~= "" then set("told", 1) end
redis.call("LTRIM", queue, ARGV[7], -1)
redis.call("HINCRBY", record, "bytes", -ARGV[8])
redis.call("HINCRBY", record, "steps", -ARGV[9])
redis.call("HINCRBY", stats, "bytes", -ARGV[8])
if ARGV[6] ~= "" then
  set("closed", 1)
  redis.call("ZADD", final, "XX", now, id)
end
if again or number("steps") >= 64 or number("bytes") >= 1048576 or has("closed") and number("attached") > number("shipped") or has("end") and not has("closed") and over() then
  redis.call("ZADD", due, now, id)
elseif number("steps") > 0 then
  redis.call("ZADD", due, now + 10000, id)
else
  redis.call("ZREM", due, id)
end
return 1
