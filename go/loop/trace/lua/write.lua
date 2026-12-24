-- id, token, lease: claims the final write
if not has("about") or not has("end") and not has("purging") or complete() then
  redis.call("ZREM", ended, id)
  redis.call("ZREM", final, id)
  return {}
end
if (score(final) or now + 1) > now then return {} end
if number("writeUntil") > now then
  redis.call("ZADD", final, get("writeUntil"), id)
  return {}
end
-- The first one waits for the last segment.
if not has("written") and not has("closed") then
  redis.call("ZADD", due, "NX", now, id)
  redis.call("ZADD", final, now + 2000, id)
  return {}
end
set("writer", ARGV[2], "writeUntil", now + ARGV[3])
redis.call("ZADD", final, now + ARGV[3], id)
local out = {get("about"), get("published") or "", get("end") or "", get("received") or "0", tostring(now), has("written") and "1" or "", tostring(number("attached"))}
for i = 1, number("attached") do
  if has("event:" .. i) then
    table.insert(out, get("event:" .. i))
    table.insert(out, get("result:" .. i))
  end
end
return out
