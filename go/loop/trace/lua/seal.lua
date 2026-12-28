if has("end") or not has("about") then
  dismiss(record, "open")
  return 0
end
if seal() == 1 then return 1 end
-- It goes on. Look at the others first.
still(record, "open", now)
return 0
