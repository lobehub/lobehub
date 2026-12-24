-- id, token, lease
if get("writer") ~= ARGV[2] or number("writeUntil") <= now then return 0 end
set("writeUntil", now + ARGV[3])
redis.call("ZADD", final, now + ARGV[3], id)
return 1
