-- token: whether an upload may still write
if get("token") ~= ARGV[1] or number("leaseUntil") <= now or has("purging") then return 0 end
return 1
