-- All keys belong to one turn, and only its own record decides about it. The
-- lists "due" and "outbox" follow, see the agenda package. Nothing that a running
-- turn needs expires.
local head, parts, inbox, steers, events, trace, items = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6], KEYS[7]
-- What is left of a turn that ended goes by itself when its deletion got lost.
-- The watchdog renews this while the turn is listed.
local leftover = 86400000
local function get(field) return redis.call("HGET", head, field) end
local function number(field) return tonumber(get(field) or "0") end
local function set(...) redis.call("HSET", head, ...) end
local function wake(at) remind(head, "due", at) end
local function announce(event)
  redis.call("RPUSH", events, event)
  first(head, "outbox", now)
end
local function fade()
  for _, key in ipairs({head, inbox, steers, events}) do redis.call("PEXPIRE", key, leftover) end
end
-- The same change again: the lists may not have followed the first time.
local function repeated()
  for _, list in ipairs({"due", "outbox"}) do
    if (due(head, list) or now + 1) <= now then remind(head, list, now) end
  end
end
-- How long a turn waits for its next try once the user stopped it: not as long as
-- others, but longer each time.
local function soon(wait)
  if wait == 0 or number("stop") == 0 then return wait end
  local tries = redis.call("HINCRBY", head, "hurried", 1)
  return math.min(wait, 1000 * 2 ^ math.min(tries - 1, 20))
end
-- Counts a lost worker. Returns how long the turn waits for the next one. The one
-- after the last wait ends the turn, at once. When that fails too, every further
-- one waits as long as the longest.
local function blame(waits)
  local crashes, wait, last, n = number("crashes") + 1, 0, 0, 0
  for one in string.gmatch(waits, "%d+") do
    n, last = n + 1, tonumber(one)
    if n == crashes then wait = last end
  end
  if crashes > n + 1 then wait = last end
  wait = soon(wait)
  set("crashes", crashes)
  if wait > 0 then wake(now + wait) end
  return wait
end
-- Whoever took the lease over holds another token and a higher epoch.
local function owned(token, epoch)
  return get("token") == token and get("epoch") == epoch and number("leaseUntil") > now
end
