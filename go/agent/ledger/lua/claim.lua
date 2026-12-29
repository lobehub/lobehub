-- worker, release, token, lease, strained, room, whether another live worker is
-- ready on another release, the workers lost until a turn is given up, the waits
-- after each of them, then the releases that live workers are leaving
local phase = get("phase")
if not phase then return {"missing"} end
local at = due(head, "due")
if not at or at > now or number("leaseUntil") > now or phase == "finished" then return {"busy"} end
local worker, release, strained, room = ARGV[1], ARGV[2], ARGV[5] == "1", tonumber(ARGV[6])
local function leaving(name)
  for i = 10, #ARGV do
    if ARGV[i] == name then return true end
  end
  return false
end
-- An orderly end of a lease clears its token. One left behind means that the
-- owner died, or was killed while it was draining.
local token, avoid = get("token") or "", get("avoid") or ""
if token ~= "" then
  local drained = get("draining") == "1"
  local last = get("release") or ""
  if avoid == "" and last ~= "" and (drained or leaving(last)) then
    avoid = last
    set("avoid", last, "avoidUntil", now + 30000)
  end
  -- The one that gets it may come later.
  set("token", "", "draining", "", "orphan", 1)
  if not drained and phase ~= "sealed" then
    -- The owner may live after all and say that it was not to blame.
    set("blamed", token)
    if blame(ARGV[9]) > 0 then return {"busy"} end
  end
end
if avoid ~= "" and avoid == release and number("avoidUntil") > now and ARGV[7] == "1" then return {"busy"} end
local crashes = number("crashes")
-- A process holds one turn that keeps losing its worker, so that the turns
-- beside it do not share its fate.
if crashes >= 2 and strained then return {"busy"} end
-- A turn too large for what is left here waits for a worker with more room. One
-- that lost too many workers is ended, which takes little.
if room > 0 and crashes < tonumber(ARGV[8]) and number("size") > room then return {"busy"} end
local epoch, orphan = number("epoch") + 1, number("orphan")
local woken = phase == "parked" and 1 or 0
if phase == "queued" or phase == "parked" then phase = "running" end
set("phase", phase, "epoch", epoch, "worker", worker, "release", release, "token", ARGV[3],
  "leaseUntil", now + ARGV[4], "draining", "", "avoid", "", "avoidUntil", 0, "orphan", 0)
wake(now + ARGV[4])
return {"ok", phase, epoch, number("rev"), number("seen"), crashes, woken, get("park") or "", get("group") or "", number("size"), get("objects") or "", number("stop") > 0 and 1 or 0, orphan}
