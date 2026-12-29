-- id
redis.call("UNLINK", head, parts, inbox, steers, events)
redis.call("ZREM", due, id)
redis.call("HDEL", index, id)
redis.call("ZREM", outbox, id)
return {"ok"}
