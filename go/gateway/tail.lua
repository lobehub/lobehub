-- All keys for a turn share one hash tag. The global notification channel is
-- a hint only. No event data or client credentials enter that channel.
local meta, seen, list = KEYS[1], KEYS[2], KEYS[3]
local cmd, channel, operation, lease = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
local function notify(kind)
  redis.call('PUBLISH', channel, cjson.encode({id=operation, kind=kind}))
end
local function refresh()
  redis.call('EXPIRE', meta, lease)
  redis.call('EXPIRE', seen, lease)
end

if cmd == 'open' then
  local identity, epoch, stream, publisher, init, incarnation = unpack(ARGV,5)
  local old = redis.call('HMGET',meta,'identity','epoch','stream','publisher')
  if old[1] then
    if old[1] ~= identity then return {'identity_conflict'} end
    if tonumber(old[2]) > tonumber(epoch) or (old[2] == epoch and old[3] ~= stream) then
      return {'stale_publisher'}
    end
  else
    redis.call('HSET',meta,'identity',identity,'status','running','incarnation',incarnation,'owner',ARGV[11])
  end
  redis.call('HSET',meta,'init',init,'epoch',epoch,'stream',stream,'publisher',publisher)
  refresh()
  if not old[1] then notify('running') end
  -- The displaced gateway can close its idle upstream without waiting for
  -- another frame. No live publisher nonce or client credential is exposed.
  if old[4] and old[4] ~= publisher then
    redis.call('PUBLISH',channel,cjson.encode({id=operation,kind='retired',retired=old[4]}))
  end
  -- Fence the previous publisher and snapshot both independent lanes
  -- atomically. The mux replay sequence has a different lifetime.
  local function cursor(scope)
    local lane = redis.call('HMGET',meta,'viewEpoch:'..scope,'viewSeq:'..scope)
    if lane[1] == epoch then return lane[2] or '0' end
    return '0'
  end
  if ARGV[12] == 'visitor' then return {'','0',cursor('visitor')} end
  return {'',cursor('owner'),cursor('workspace')}
end
if cmd == 'release' then
  if redis.call('HGET',meta,'publisher') == ARGV[5] then
    redis.call('HDEL',meta,'publisher')
    refresh()
  end
  return ''
end
if cmd == 'revoke' then
  if redis.call('EXISTS',meta) == 0 then return 'missing' end
  local key = 'rev:' .. ARGV[5]
  if redis.call('HEXISTS',meta,key)==0 then
    if tonumber(redis.call('HGET',meta,'revocations') or '0')>=4096 then return 'capacity' end
    redis.call('HINCRBY',meta,'revocations',1)
  end
  redis.call('HSET',meta,key,ARGV[6])
  notify('revoked')
  return ''
end
if cmd == 'read' then
  local scope, after = ARGV[5], tonumber(ARGV[6])
  local state = redis.call('HMGET',meta,'init','status','incarnation','publisher','seq:'..scope,'terminal')
  if not state[1] then return {} end
  local count = tonumber(state[5] or '0')
  local out = {state[1],state[2],state[3],state[4] or '',tostring(count),''}
  if scope == 'owner' then out[6] = state[6] or '' end
  out[7] = redis.call('HGET',meta,'rev:'..redis.call('HGET',meta,'owner')) or ''
  for i=7,#ARGV do
    out[#out+1] = redis.call('HGET',meta,'rev:'..ARGV[i]) or ''
  end
  if after < count then
    local items = redis.call('LRANGE',list,after-count,-1)
    for _,entry in ipairs(items) do out[#out+1] = entry end
  end
  return out
end
if cmd ~= 'publish' then return 'unsupported' end
local publisher, eventID, digest, scope, data, terminal, viewSeq, frameLimit, byteLimit, keyLimit = unpack(ARGV,5)
local state = redis.call('HMGET',meta,'publisher','status','epoch')
if state[1] ~= publisher then return 'stale_publisher' end
local duplicate = redis.call('HGET',seen,eventID)
if duplicate then
  if duplicate ~= digest then return 'event_conflict' end
  return ''
end
if state[2] ~= 'running' then return 'already_ended' end
if terminal == '' and redis.call('HLEN',seen) >= tonumber(keyLimit) then return 'capacity' end
if viewSeq ~= '0' then
  local prior = redis.call('HMGET',meta,'viewEpoch:'..scope,'viewSeq:'..scope,'scopes')
  if prior[1]==state[3] and tonumber(prior[2]) >= tonumber(viewSeq) then return 'stale_view' end
  if not prior[1] then
    if tonumber(prior[3] or '0')>=32 then return 'scope_limit' end
    redis.call('HINCRBY',meta,'scopes',1)
  end
  redis.call('HSET',meta,'viewEpoch:'..scope,state[3],'viewSeq:'..scope,viewSeq)
end
if terminal ~= '' then
  -- The owner sees the original terminal. Other scopes synthesize the same
  -- pair of end frames from the status alone, including a first-time reader.
  redis.call('HSET',meta,'status',terminal,'terminal',data)
else
  local key = 'bytes:'..scope
  local bytes = 0
  if redis.call('HEXISTS',meta,'seq:'..scope)==0 then redis.call('DEL',list) end
  if redis.call('EXISTS',list)==1 then bytes=tonumber(redis.call('HGET',meta,key) or '0') end
  local count = redis.call('RPUSH',list,data)
  bytes = bytes + #data
  while count > tonumber(frameLimit) or bytes > tonumber(byteLimit) do
    local evicted = redis.call('LPOP',list)
    if not evicted then bytes=0 break end
    bytes = bytes - #evicted
    count = count - 1
  end
  redis.call('HSET',meta,key,bytes)
  redis.call('HINCRBY',meta,'seq:'..scope,1)
  redis.call('EXPIRE',list,lease)
end
redis.call('HSET',seen,eventID,digest)
refresh()
notify(terminal)
return ''
