-- token, lease
if get("writer") ~= ARGV[1] or number("writeUntil") <= now then return 0 end
set("writeUntil", now + ARGV[2])
remind(record, "final", now + ARGV[2])
return 1
