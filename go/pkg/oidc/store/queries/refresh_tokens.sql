-- name: GetRefreshToken :one
SELECT * FROM oidc_refresh_tokens WHERE id = $1;

-- name: DeleteRefreshToken :exec
DELETE FROM oidc_refresh_tokens WHERE id = $1;

-- name: SaveRefreshToken :exec
INSERT INTO oidc_refresh_tokens (id, data, expires_at, user_id, client_id, grant_id)
VALUES (@id, @data, @expires_at, @user_id, @client_id, sqlc.narg(grant_id))
ON CONFLICT (id) DO UPDATE SET
  data = excluded.data,
  expires_at = excluded.expires_at,
  user_id = excluded.user_id,
  client_id = excluded.client_id,
  grant_id = coalesce(excluded.grant_id, oidc_refresh_tokens.grant_id),
  updated_at = now();

-- name: ConsumeRefreshToken :execrows
-- Only the first use counts: a later one must not restart the grace period.
UPDATE oidc_refresh_tokens SET consumed_at = coalesce(consumed_at, now()), updated_at = now() WHERE id = $1;

-- name: DeleteRefreshTokensOfUser :exec
DELETE FROM oidc_refresh_tokens WHERE user_id = $1;

-- name: DeleteRefreshTokensOfGrant :exec
DELETE FROM oidc_refresh_tokens WHERE grant_id = $1;

-- name: DeleteRefreshTokensOfClient :exec
DELETE FROM oidc_refresh_tokens WHERE client_id = $1;
