-- token, publication, revision, gap, closes, count, bytes, steps, attached
if get("token") ~= ARGV[1] or number("leaseUntil") <= now or has("purging") then return 0 end
-- It is the same one when a late result came after the bucket was emptied.
local step = tonumber(ARGV[3]) - number("revision")
if step ~= 0 and step ~= 1 then return 0 end
local again = has("again") or get("at:upload") ~= get("leasedAt")
redis.call("HDEL", record, "token", "leaseUntil", "leasedAt", "again", "failures")
set("published", ARGV[2], "revision", ARGV[3], "shipped", ARGV[9])
if ARGV[4] ~= "" then set("told", 1) end
redis.call("LTRIM", queue, ARGV[6], -1)
redis.call("HINCRBY", record, "bytes", -ARGV[7])
redis.call("HINCRBY", record, "steps", -ARGV[8])
if ARGV[5] ~= "" then
  set("closed", 1)
  still(record, "final", now)
end
if again or number("steps") >= 64 or number("bytes") >= 1048576 or has("closed") and number("attached") > number("shipped") or has("end") and not has("closed") and over() then
  remind(record, "upload", now)
elseif number("steps") > 0 then
  remind(record, "upload", now + 10000)
else
  dismiss(record, "upload")
end
return 1
