dismiss(head, "due")
dismiss(head, "outbox")
redis.call("UNLINK", head, parts, inbox, steers, events)
return {"ok"}
