-- What the example service may do in LobeHub's database. Create the role, then run
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f go/hello/store/grants.sql
-- as the owner of the tables. Replace lobehub_hello if the role has another name.

GRANT SELECT (id) ON users TO lobehub_hello;
