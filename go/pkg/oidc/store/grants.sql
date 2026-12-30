-- What the OIDC service may do in LobeHub's database. Create the role, then run
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f go/pkg/oidc/store/grants.sql
-- as the owner of the tables. Replace lobehub_oidc if the role has another name.

GRANT SELECT, INSERT, UPDATE, DELETE ON
  oidc_access_tokens,
  oidc_authorization_codes,
  oidc_clients,
  oidc_device_codes,
  oidc_grants,
  oidc_interactions,
  oidc_refresh_tokens,
  oidc_sessions
TO lobehub_oidc;

GRANT SELECT, DELETE ON oidc_consents TO lobehub_oidc;
