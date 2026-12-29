-- What a script does with the lists of agenda.go. It changes the time in the
-- record of the owner, and the caller then changes the lists. The times are in
-- whole milliseconds. Their fraction makes two reminders for the same moment
-- differ, so that nobody takes a new one for the one it has read.
local moves = {}
local t = redis.call("TIME")
local now = t[1] * 1000 + math.floor(t[2] / 1000)
-- The millisecond in which the owner of a record is due on a list, or nil.
local function due(record, list)
  local at = redis.call("HGET", record, "at:" .. list)
  return at and math.floor(tonumber(at))
end
local function move(list, old, new, urgent)
  for _, one in ipairs(moves) do
    if one[1] == list then
      one[3], one[4] = new, urgent
      return
    end
  end
  moves[#moves + 1] = {list, old, new, urgent}
end
local function dismiss(record, list)
  local old = redis.call("HGET", record, "at:" .. list)
  if not old then return end
  redis.call("HDEL", record, "at:" .. list)
  move(list, old, "", "0")
end
local function remind(record, list, at)
  local old = redis.call("HGET", record, "at:" .. list) or ""
  local mark = redis.call("HINCRBY", record, "mark", 1) % 4096
  local new = string.format("%.12f", math.floor(at) + mark / 4096)
  redis.call("HSET", record, "at:" .. list, new)
  move(list, old, new, at <= now and "1" or "0")
end
-- Reminds unless there is an earlier time, or any time at all, or none.
local function sooner(record, list, at)
  if (due(record, list) or at + 1) > at then remind(record, list, at) end
end
local function first(record, list, at)
  if not due(record, list) then remind(record, list, at) end
end
local function still(record, list, at)
  if due(record, list) then remind(record, list, at) end
end
