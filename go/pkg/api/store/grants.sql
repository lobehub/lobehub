-- What the API service may do in LobeHub's database. Create the role, then run
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f go/pkg/api/store/grants.sql
-- as the owner of the tables. Replace lobehub_api if the role has another name.

GRANT SELECT ON messages, topics TO lobehub_api;
