-- name: GetAccessToken :one
SELECT * FROM oidc_access_tokens WHERE id = $1;

-- name: DeleteAccessToken :exec
DELETE FROM oidc_access_tokens WHERE id = $1;

-- name: SaveAccessToken :exec
INSERT INTO oidc_access_tokens (id, data, expires_at, user_id, client_id, grant_id)
VALUES (@id, @data, @expires_at, @user_id, @client_id, sqlc.narg(grant_id))
ON CONFLICT (id) DO UPDATE SET
  data = excluded.data,
  expires_at = excluded.expires_at,
  user_id = excluded.user_id,
  client_id = excluded.client_id,
  grant_id = coalesce(excluded.grant_id, oidc_access_tokens.grant_id),
  updated_at = now();

-- name: ConsumeAccessToken :exec
-- Only the first use counts: a later one must not restart the grace period.
UPDATE oidc_access_tokens SET consumed_at = now(), updated_at = now() WHERE id = $1 AND consumed_at IS NULL;

-- name: DeleteAccessTokensOfUser :exec
DELETE FROM oidc_access_tokens WHERE user_id = $1;

-- name: DeleteAccessTokensOfGrant :exec
DELETE FROM oidc_access_tokens WHERE grant_id = $1;

-- name: DeleteAccessTokensOfClient :exec
DELETE FROM oidc_access_tokens WHERE client_id = $1;

-- name: TakeRegistrationToken :one
-- The delete is the check, so two registrations cannot both use one token.
DELETE FROM oidc_access_tokens
WHERE id = @id AND client_id = @client_id AND data ->> 'kind' = 'InitialAccessToken'
RETURNING *;
