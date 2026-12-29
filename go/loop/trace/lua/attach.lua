-- event, result, about: adds a result that arrived late. Once the record is
-- gone, about says where the snapshot is, and the result gets a record again.
if not has("about") then
  if ARGV[3] == "" then return 2 end
  set("about", ARGV[3], "purging", 1, "written", 0)
  fade()
end
if has("retired") then return 0 end
local function again()
  remind(record, "ended", now)
  remind(record, "final", now)
end
local place = get("named:" .. ARGV[1])
if place then
  if get("result:" .. place) ~= ARGV[2] then return -1 end
  -- The lists may not have followed the first time. Nothing changes in the record,
  -- but the times are new, so the lists get them.
  if has("written") and not complete() then again() end
  return 1
end
local n = redis.call("HINCRBY", record, "attached", 1)
set("named:" .. ARGV[1], n, "event:" .. n, ARGV[1], "result:" .. n, ARGV[2])
if has("closed") and not has("purging") then sooner(record, "upload", now) end
if has("written") then again() end
return 1
