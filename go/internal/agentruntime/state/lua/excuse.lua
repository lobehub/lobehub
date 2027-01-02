-- token: an owner that lost its lease lives, so the turn is not to blame. It has
-- stopped its work, even if a renewal that it did not hear of still lasts.
local phase = get("phase")
if not phase then return {"missing"} end
if ARGV[1] == get("token") then
  set("token", "", "leaseUntil", 0, "worker", "", "draining", "", "orphan", 1)
elseif ARGV[1] == get("blamed") then
  set("blamed", "", "crashes", math.max(0, number("crashes") - 1))
else
  return {"stale"}
end
if number("leaseUntil") <= now and phase ~= "finished" and due(head, "due") then wake(now) end
return {"ok"}
