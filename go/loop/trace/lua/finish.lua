-- id, token, how many late results are written
if get("writer") ~= ARGV[2] then return 0 end
redis.call("HDEL", record, "writer", "writeUntil", "writeFailures")
set("written", ARGV[3])
if not complete() then
  redis.call("ZADD", final, now, id)
  return 1
end
redis.call("ZREM", ended, id)
redis.call("ZREM", final, id)
-- The recording has done its duty.
if not has("purging") then redis.call("ZADD", expiry, now, id) else forget() end
return 1
