-- token, epoch, nonce, result, delay, avoided release, events...
local result = ARGV[4]
if get("settled") == ARGV[3] then
  repeated()
  return {"ok"}
end
if not owned(ARGV[1], ARGV[2]) then return {"stale"} end
local phase = get("phase")
if result == "parked" and phase ~= "parking" or result == "finished" and phase ~= "sealed" then return {"stale"} end
set("settled", ARGV[3], "token", "", "leaseUntil", 0, "worker", "")
if result == "parked" then
  set("phase", "parked")
  for i = 7, #ARGV do announce(ARGV[i]) end
  if number("wake") > number("seen") then wake(now)
  elseif number("deadline") > 0 then wake(math.max(now, number("deadline")))
  else dismiss(head, "due") end
elseif result == "finished" then
  set("phase", "finished")
  dismiss(head, "due")
  -- Messages that nobody took in are shown until the host, which hears of the end
  -- below, has put them back into its own queue.
  local left = {}
  local states = redis.call("HGETALL", steers)
  for i = 2, #states, 2 do
    local seq = string.match(states[i], "^p(%d+)$")
    local message = seq and redis.call("HGET", inbox, "n:" .. seq)
    if message then left[#left + 1] = {states[i - 1], states[i], "n:" .. seq, message} end
  end
  redis.call("UNLINK", parts, inbox, steers)
  for _, one in ipairs(left) do
    redis.call("HSET", steers, one[1], one[2])
    redis.call("HSET", inbox, one[3], one[4])
  end
  -- Its trace waited for the commit.
  if redis.call("EXISTS", trace) == 1 then
    sooner(trace, "upload", now)
    still(trace, "final", now)
  end
  for i = 7, #ARGV do announce(ARGV[i]) end
  fade()
else
  -- A draining owner names its release. For a while the turn prefers another.
  if ARGV[6] ~= "" then set("avoid", ARGV[6], "avoidUntil", now + ARGV[5] + 30000) end
  wake(now + ARGV[5])
end
return {"ok"}
