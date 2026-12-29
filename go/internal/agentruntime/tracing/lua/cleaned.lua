-- token, action, what stays of about, how long until the second look
if get("token") ~= ARGV[1] or number("leaseUntil") <= now then return 0 end
redis.call("HDEL", record, "token", "leaseUntil", "leasedAt", "again", "failures")
dismiss(record, "upload")
if ARGV[2] == "sweep" then
  dismiss(record, "expiry")
  forget()
  return 1
end
redis.call("UNLINK", queue)
-- The snapshot knows which results it has. Only those that it lacks stay.
local written = number("written")
local stays = {about = true, purging = true, retired = true, written = true, attached = true, writer = true, writeUntil = true, writeFailures = true, mark = true}
for i = written + 1, number("attached") do
  stays["event:" .. i], stays["result:" .. i], stays["named:" .. get("event:" .. i)] = true, true, true
end
for _, field in ipairs(redis.call("HKEYS", record)) do
  if not stays[field] and string.sub(field, 1, 3) ~= "at:" then redis.call("HDEL", record, field) end
end
-- An upload that timed out can still arrive. Look once more.
set("about", ARGV[3], "recheckAt", now + ARGV[4])
remind(record, "expiry", now + ARGV[4])
return 1
