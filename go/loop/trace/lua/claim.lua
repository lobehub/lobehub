-- token, lease
if not has("about") or later("upload") and later("expiry") then return {} end
if number("leaseUntil") > now then
  -- Somebody works on it, and looks again afterwards.
  set("again", 1)
  if due(record, "upload") then remind(record, "upload", number("leaseUntil")) end
  if not later("expiry") then remind(record, "expiry", number("leaseUntil")) end
  return {}
end
local function lease(list)
  local till = now + tonumber(ARGV[2])
  remind(record, list, till)
  set("token", ARGV[1], "leaseUntil", till, "leasedAt", get("at:" .. list))
  redis.call("HDEL", record, "again")
end
-- The recording goes only after the snapshot is written.
if not later("expiry") then
  if has("purging") or complete() then
    local sweep = has("recheckAt")
    lease("expiry")
    dismiss(record, "upload")
    set("purging", 1)
    return {sweep and "sweep" or "delete", get("about")}
  end
  -- The next write says so again.
  dismiss(record, "expiry")
end
if later("upload") then return {} end
if has("purging") then
  dismiss(record, "upload")
  return {}
end
-- Whole steps, at most 64 or 1 MiB of them. A larger one goes alone. A part that
-- went to the bucket by itself counts with its real size, see bodies.go.
local count, bytes, steps, seen, size, index = 0, 0, 0, 0, 0, 0
while steps < 64 do
  local item = redis.call("LINDEX", queue, index)
  if not item then break end
  index = index + 1
  local length = #item - string.find(item, ":", 1, true)
  seen = seen + length
  size = size + (tonumber(string.match(item, "^%a%d+:@%w+%.zst:(%d+):") or "") or length)
  if string.sub(item, 1, 1) == "e" then
    if steps > 0 and size > 1048576 then break end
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
  dismiss(record, "upload")
  return {}
end
lease("upload")
local out = {"publish", get("about"), get("published") or "", get("epoch") or "1", gap and "1" or "", close and get("end") or "", tostring(count), tostring(bytes), tostring(steps), tostring(attached)}
for i = 1, attached do table.insert(out, get("result:" .. i)) end
if count > 0 then
  for _, item in ipairs(redis.call("LRANGE", queue, 0, count - 1)) do table.insert(out, item) end
end
return out
