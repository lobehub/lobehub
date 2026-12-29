-- token, how many late results are written
if get("writer") ~= ARGV[1] then return 0 end
redis.call("HDEL", record, "writer", "writeUntil", "writeFailures")
set("written", ARGV[2])
if not complete() then
  remind(record, "final", now)
  return 1
end
dismiss(record, "ended")
dismiss(record, "final")
-- The recording has done its duty.
if not has("purging") then remind(record, "expiry", now) else forget() end
return 1
