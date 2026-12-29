-- token, which work: upload or final
local upload = ARGV[2] == "upload"
if get(upload and "token" or "writer") ~= ARGV[1] then return 0 end
local failures = redis.call("HINCRBY", record, upload and "failures" or "writeFailures", 1)
local at = now + math.min(120000, 500 * 2 ^ math.min(8, failures))
if upload then
  redis.call("HDEL", record, "token", "leaseUntil", "leasedAt")
  remind(record, has("purging") and "expiry" or "upload", at)
else
  redis.call("HDEL", record, "writer", "writeUntil")
  remind(record, "final", at)
end
return failures
