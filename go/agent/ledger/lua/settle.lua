-- id, token, epoch, nonce, result, delay, avoided release, events...
local result = ARGV[5]
if get("settled") == ARGV[4] then return {"ok"} end
if not owned(ARGV[2], ARGV[3]) then return {"stale"} end
local phase = get("phase")
if result == "parked" and phase ~= "parking" or result == "finished" and phase ~= "sealed" then return {"stale"} end
set("settled", ARGV[4], "token", "", "leaseUntil", 0, "worker", "")
if result == "parked" then
  set("phase", "parked")
  for i = 8, #ARGV do announce(ARGV[i]) end
  if number("wake") > number("seen") then wake(now)
  elseif number("deadline") > 0 then wake(math.max(now, number("deadline")))
  else redis.call("ZREM", due, id) end
elseif result == "finished" then
  set("phase", "finished")
  redis.call("ZREM", due, id)
  redis.call("HDEL", index, id)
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
    redis.call("ZADD", upload, "LT", now, id)
    redis.call("ZADD", final, "XX", now, id)
  end
  for i = 8, #ARGV do announce(ARGV[i]) end
else
  -- A draining owner names its release. For a while the turn prefers another.
  if ARGV[7] ~= "" then set("avoid", ARGV[7], "avoidUntil", now + ARGV[6] + 30000) end
  wake(now + ARGV[6])
end
return {"ok"}
