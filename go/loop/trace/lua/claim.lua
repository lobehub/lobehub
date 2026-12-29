-- id, token, lease
if not has("about") then
  redis.call("ZREM", due, id)
  redis.call("ZREM", expiry, id)
  return {}
end
if number("leaseUntil") > now then
  -- Somebody works on it, and looks again afterwards.
  set("again", 1)
  if score(due) then redis.call("ZADD", due, get("leaseUntil"), id) end
  if (score(expiry) or now + 1) <= now then redis.call("ZADD", expiry, get("leaseUntil"), id) end
  return {}
end
local function lease(...)
  local till = now + tonumber(ARGV[3])
  set("token", ARGV[2], "leaseUntil", till)
  redis.call("HDEL", record, "again")
  return till
end
-- The recording goes only after the snapshot is written.
if (score(expiry) or now + 1) <= now then
  if has("purging") or complete() then
    local sweep = has("recheckAt")
    redis.call("ZADD", expiry, lease(), id)
    redis.call("ZREM", due, id)
    set("purging", 1)
    return {sweep and "sweep" or "delete", get("about")}
  end
  -- The next write says so again.
  redis.call("ZREM", expiry, id)
end
if (score(due) or now + 1) > now then return {} end
if has("purging") then
  redis.call("ZREM", due, id)
  return {}
end
-- Whole steps, at most 64 or 1 MiB of them. A larger one goes alone.
local count, bytes, steps, seen, index = 0, 0, 0, 0, 0
while steps < 64 do
  local item = redis.call("LINDEX", queue, index)
  if not item then break end
  index = index + 1
  seen = seen + #item - string.find(item, ":", 1, true)
  if string.sub(item, 1, 1) == "e" then
    if steps > 0 and seen > 1048576 then break end
    count, bytes, steps = index, seen, steps + 1
  end
end
local length = redis.call("LLEN", queue)
local close = has("end") and not has("closed") and over() and steps == number("steps")
if close then count, bytes = length, number("bytes") end
local gap, attached = has("gap"), number("attached")
-- What arrived after the end waits for it.
if not close and not has("closed") then attached = 0 end
if count == 0 and not close and attached <= number("shipped") and (not gap or has("told")) then
  redis.call("ZREM", due, id)
  return {}
end
redis.call("ZADD", due, lease(), id)
local out = {"publish", get("about"), get("published") or "", get("epoch") or "1", gap and "1" or "", close and get("end") or "", tostring(count), tostring(bytes), tostring(steps), tostring(attached)}
for i = 1, attached do table.insert(out, get("result:" .. i)) end
if count > 0 then
  for _, item in ipairs(redis.call("LRANGE", queue, 0, count - 1)) do table.insert(out, item) end
end
return out
