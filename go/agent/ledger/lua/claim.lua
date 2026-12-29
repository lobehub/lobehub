-- id, worker, release, token, lease, strained
local phase = get("phase")
local score = redis.call("ZSCORE", due, id)
if not phase then
  redis.call("ZREM", due, id)
  redis.call("HDEL", index, id)
  return {"missing"}
end
if not score or tonumber(score) > now or number("leaseUntil") > now then return {"busy"} end
if phase == "finished" then
  redis.call("ZREM", due, id)
  return {"busy"}
end
local worker, release, strained = ARGV[2], ARGV[3], ARGV[6] == "1"
-- Whether another live worker is in this state, on this release or on another.
local function present(state, name, equal)
  local all = redis.call("HGETALL", workers)
  for i = 1, #all, 2 do
    local s, seen, r = string.match(all[i + 1], "^(%a+)|%d+|(%d+)|(.*)$")
    if all[i] ~= worker and s == state and now - tonumber(seen) <= 5000 and (r == name) == equal then return true end
  end
  return false
end
-- An orderly end of a lease clears its token. One left behind means that the
-- owner died, or was killed while it was draining.
local orphan = (get("token") or "") ~= ""
local drained = get("draining") == "1"
local avoid = get("avoid") or ""
if orphan and avoid == "" then
  local last = get("release") or ""
  if last ~= "" and (drained or present("draining", last, true)) then
    avoid = last
    set("avoid", last, "avoidUntil", now + 30000)
  end
end
if avoid ~= "" and avoid == release and number("avoidUntil") > now and present("ready", release, false) then
  return {"busy"}
end
local crashes = number("crashes")
if orphan and not drained and phase ~= "sealed" then crashes = crashes + 1 end
-- A process holds one turn that keeps losing its worker, so that the turns
-- beside it do not share its fate.
if crashes >= 2 and strained then return {"busy"} end
local epoch = number("epoch") + 1
local woken = phase == "parked" and 1 or 0
if phase == "queued" or phase == "parked" then phase = "running" end
set("phase", phase, "epoch", epoch, "worker", worker, "release", release, "token", ARGV[4],
  "leaseUntil", now + ARGV[5], "crashes", crashes, "draining", "", "avoid", "", "avoidUntil", 0)
wake(now + ARGV[5])
return {"ok", phase, epoch, number("rev"), number("seen"), number("accepted"), crashes, woken, get("park") or "", orphan and 1 or 0}
