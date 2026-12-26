-- Every key belongs to one partition, so a script can change a turn and the
-- indexes that lead to it together. Nothing a running turn needs expires.
local head, parts, inbox, steers, events = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5]
local due, index, outbox, workers = KEYS[6], KEYS[7], KEYS[8], KEYS[9]
local trace, items, traces, upload, ongoing, ended, final = KEYS[10], KEYS[11], KEYS[12], KEYS[13], KEYS[15], KEYS[16], KEYS[17]
local id = ARGV[1]
local t = redis.call("TIME")
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local function get(field) return redis.call("HGET", head, field) end
local function number(field) return tonumber(get(field) or "0") end
local function set(...) redis.call("HSET", head, ...) end
local function wake(at) redis.call("ZADD", due, at, id) end
local function announce(event)
  redis.call("RPUSH", events, event)
  redis.call("ZADD", outbox, "NX", now, id)
end
-- Whoever took the lease over holds another token and a higher epoch.
local function owned(token, epoch)
  return get("token") == token and get("epoch") == epoch and number("leaseUntil") > now
end
