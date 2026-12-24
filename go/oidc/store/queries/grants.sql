-- name: GetGrant :one
SELECT * FROM oidc_grants WHERE id = $1;

-- name: DeleteGrant :exec
DELETE FROM oidc_grants WHERE id = $1;

-- name: ListGrantsOfUser :many
SELECT * FROM oidc_grants WHERE user_id = $1 AND expires_at > now() ORDER BY created_at DESC;

-- name: ListGrantsOfClient :many
SELECT * FROM oidc_grants WHERE user_id = $1 AND client_id = $2 AND expires_at > now()
ORDER BY created_at DESC, id LIMIT @most OFFSET @skip;

-- name: SaveGrant :exec
INSERT INTO oidc_grants (id, data, expires_at, user_id, client_id)
VALUES (@id, @data, @expires_at, @user_id, @client_id)
ON CONFLICT (id) DO UPDATE SET
  data = excluded.data,
  expires_at = excluded.expires_at,
  user_id = excluded.user_id,
  client_id = excluded.client_id,
  updated_at = now();

-- name: DeleteGrantsOfUser :exec
DELETE FROM oidc_grants WHERE user_id = $1;

-- name: DeleteGrantsOfClient :exec
DELETE FROM oidc_grants WHERE client_id = $1;
