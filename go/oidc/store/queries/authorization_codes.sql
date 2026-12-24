-- name: GetAuthorizationCode :one
SELECT * FROM oidc_authorization_codes WHERE id = $1;

-- name: DeleteAuthorizationCode :exec
DELETE FROM oidc_authorization_codes WHERE id = $1;

-- name: SaveAuthorizationCode :exec
INSERT INTO oidc_authorization_codes (id, data, expires_at, user_id, client_id, grant_id)
VALUES (@id, @data, @expires_at, @user_id, @client_id, sqlc.narg(grant_id))
ON CONFLICT (id) DO UPDATE SET
  data = excluded.data,
  expires_at = excluded.expires_at,
  user_id = excluded.user_id,
  client_id = excluded.client_id,
  grant_id = coalesce(excluded.grant_id, oidc_authorization_codes.grant_id),
  updated_at = now();

-- name: ConsumeAuthorizationCode :exec
-- Only the first use counts: a later one must not restart the grace period.
UPDATE oidc_authorization_codes SET consumed_at = now(), updated_at = now() WHERE id = $1 AND consumed_at IS NULL;

-- name: DeleteAuthorizationCodesOfUser :exec
DELETE FROM oidc_authorization_codes WHERE user_id = $1;

-- name: DeleteAuthorizationCodesOfGrant :exec
DELETE FROM oidc_authorization_codes WHERE grant_id = $1;
