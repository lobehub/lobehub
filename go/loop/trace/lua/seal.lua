-- id
if has("end") or not has("about") then redis.call("ZREM", open, id) return 0 end
if seal() == 1 then return 1 end
-- It goes on. Look at the others first.
redis.call("ZADD", open, "XX", now, id)
return 0
