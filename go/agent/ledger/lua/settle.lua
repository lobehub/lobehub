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
  redis.call("UNLINK", parts, inbox, steers)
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
