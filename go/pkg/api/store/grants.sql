-- What the API service may do in LobeHub's database. Create the role, then run
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f go/pkg/api/store/grants.sql
-- as the owner of the tables. Replace lobehub_api if the role has another name.

GRANT SELECT ON messages, topics TO lobehub_api;

-- Who sent a request: nothing else of the account can be read.
GRANT SELECT (id, banned, ban_expires, sessions_revoked_at) ON users TO lobehub_api;
GRANT SELECT (workspace_id, user_id, deleted_at) ON workspace_members TO lobehub_api;

-- Who has signed in to the website. Nothing here can begin, prolong or end that.
GRANT SELECT (token, user_id, expires_at) ON auth_sessions TO lobehub_api;

-- Which passkeys a user has: not the keys that their signatures are checked with.
GRANT SELECT (id, "userId", "credentialID", name, "rpId", "createdAt") ON passkey TO lobehub_api;
