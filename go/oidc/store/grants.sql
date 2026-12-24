-- What the OIDC service may do in LobeHub's database. Create the role, then run
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f go/oidc/store/grants.sql
-- as the owner of the tables. Replace lobehub_oidc if the role has another name.

GRANT SELECT (enabled) ON oidc_clients TO lobehub_oidc;
