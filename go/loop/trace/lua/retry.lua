-- id, token, which work: upload or final
local upload = ARGV[3] == "upload"
if get(upload and "token" or "writer") ~= ARGV[2] then return 0 end
local failures = redis.call("HINCRBY", record, upload and "failures" or "writeFailures", 1)
local at = now + math.min(120000, 500 * 2 ^ math.min(8, failures))
if upload then
  redis.call("HDEL", record, "token", "leaseUntil")
  if has("purging") then redis.call("ZADD", expiry, at, id)
  else redis.call("ZADD", due, at, id) end
else
  redis.call("HDEL", record, "writer", "writeUntil")
  redis.call("ZADD", final, at, id)
end
return failures
