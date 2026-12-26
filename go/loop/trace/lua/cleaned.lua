-- id, token, action, what stays of about, how long until the second look
if get("token") ~= ARGV[2] or number("leaseUntil") <= now then return 0 end
redis.call("HDEL", record, "token", "leaseUntil", "again", "failures")
redis.call("ZREM", due, id)
if ARGV[3] == "sweep" then
  redis.call("ZREM", expiry, id)
  forget()
  return 1
end
redis.call("HINCRBY", stats, "bytes", -number("bytes"))
redis.call("UNLINK", queue)
-- The snapshot knows which results it has. Only those that it lacks stay.
local written = number("written")
local stays = {about = true, purging = true, retired = true, written = true, attached = true, writer = true, writeUntil = true, writeFailures = true}
for i = written + 1, number("attached") do
  stays["event:" .. i], stays["result:" .. i], stays["named:" .. get("event:" .. i)] = true, true, true
end
for _, field in ipairs(redis.call("HKEYS", record)) do
  if not stays[field] then redis.call("HDEL", record, field) end
end
-- An upload that timed out can still arrive. Look once more.
set("about", ARGV[4], "recheckAt", now + ARGV[5])
redis.call("ZADD", expiry, now + ARGV[5], id)
return 1
