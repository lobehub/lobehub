-- Looks after a turn that is on the list of all turns. Returns the workers it lost
-- in a row, whether nobody holds it, and whether it ended.
local phase = get("phase")
if not phase then return {"missing"} end
local waits = redis.call("LLEN", events) > 0
if phase == "finished" then
  fade()
  -- Also when only the deletion is missing.
  first(head, "outbox", now)
  return {"ok", 0, 0, 1}
end
if waits then first(head, "outbox", now) end
if not due(head, "due") and (phase ~= "parked" or number("wake") > number("seen")) then
  -- A live lease ends first, so its owner is never raced.
  wake(math.max(now, number("leaseUntil")))
end
local free = number("leaseUntil") <= now
local crashes = number("crashes")
if free and (get("token") or "") ~= "" and get("draining") ~= "1" and phase ~= "sealed" then crashes = crashes + 1 end
return {"ok", crashes, free and 1 or 0, 0}
