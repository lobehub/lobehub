-- name: GetSession :one
SELECT * FROM oidc_sessions WHERE id = $1;

-- name: DeleteSession :exec
DELETE FROM oidc_sessions WHERE id = $1;

-- name: GetSessionByUID :one
SELECT * FROM oidc_sessions WHERE data ->> 'uid' = @uid::text LIMIT 1;

-- name: SaveSession :exec
INSERT INTO oidc_sessions (id, data, expires_at, user_id)
VALUES (@id, @data, @expires_at, @user_id)
ON CONFLICT (id) DO UPDATE SET
  data = excluded.data,
  expires_at = excluded.expires_at,
  user_id = excluded.user_id,
  updated_at = now();

-- name: DeleteSessionsOfUser :exec
DELETE FROM oidc_sessions WHERE user_id = $1;
