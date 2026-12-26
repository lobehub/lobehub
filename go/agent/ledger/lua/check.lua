-- id. Repairs the index entry of a turn, and returns whether that was needed,
-- the workers it lost in a row, and whether nobody holds it.
local phase = get("phase")
if not phase or phase == "finished" then
  redis.call("ZREM", due, id)
  redis.call("HDEL", index, id)
  return {"ok", 0, 0, 0}
end
local repaired = 0
if not redis.call("ZSCORE", due, id) then
  -- A live lease ends first, so its owner is never raced. A parked turn without
  -- a deadline is not due before a signal arrives.
  local at = math.max(now, number("leaseUntil"))
  if phase == "parked" and number("wake") <= number("seen") then
    at = number("deadline") > 0 and math.max(now, number("deadline")) or 0
  end
  if at > 0 then
    wake(at)
    repaired = 1
  end
end
if redis.call("LLEN", events) > 0 and redis.call("ZADD", outbox, "NX", now, id) == 1 then repaired = 1 end
local free = number("leaseUntil") <= now
local crashes = number("crashes")
if free and (get("token") or "") ~= "" and get("draining") ~= "1" and phase ~= "sealed" then crashes = crashes + 1 end
return {"ok", repaired, crashes, free and 1 or 0}
