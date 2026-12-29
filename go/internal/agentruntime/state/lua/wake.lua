-- epoch, rev. Has a worker look at a turn that waits, unless it
-- changed since the caller read it.
if get("phase") ~= "parked" or get("epoch") ~= ARGV[1] or get("rev") ~= ARGV[2] or number("leaseUntil") > now then return {"busy"} end
if (due(head, "due") or now + 1) <= now then return {"busy"} end
wake(now)
return {"ok"}
