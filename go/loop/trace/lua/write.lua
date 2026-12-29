-- token, lease: claims the final write
if not has("about") then return {} end
if not has("end") and not has("purging") or complete() then
  dismiss(record, "ended")
  dismiss(record, "final")
  return {}
end
if later("final") then return {} end
if number("writeUntil") > now then
  remind(record, "final", number("writeUntil"))
  return {}
end
-- The first one waits for the last segment.
if not has("written") and not has("closed") then
  first(record, "upload", now)
  remind(record, "final", now + 2000)
  return {}
end
set("writer", ARGV[1], "writeUntil", now + ARGV[2])
remind(record, "final", now + ARGV[2])
local out = {get("about"), get("published") or "", get("end") or "", get("received") or "0", tostring(now), has("written") and "1" or "", tostring(number("attached"))}
for i = 1, number("attached") do
  if has("event:" .. i) then
    table.insert(out, get("event:" .. i))
    table.insert(out, get("result:" .. i))
  end
end
return out
