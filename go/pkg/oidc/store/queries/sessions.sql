-- name: GetSession :one
SELECT * FROM oidc_sessions WHERE id = $1;

-- name: DeleteSession :execrows
-- No rows when another request was faster.
DELETE FROM oidc_sessions WHERE id = $1;

-- name: GetSessionByUID :one
SELECT * FROM oidc_sessions WHERE data ->> 'uid' = @uid::text LIMIT 1;

-- name: CreateSession :exec
INSERT INTO oidc_sessions (id, data, expires_at, user_id)
VALUES (@id, @data, @expires_at, @user_id);

-- name: UpdateSession :execrows
-- No rows when the session has ended meanwhile, which must not bring it back.
UPDATE oidc_sessions SET
  data = @data,
  expires_at = @expires_at,
  user_id = @user_id,
  updated_at = now()
WHERE id = @id;

-- name: DeleteSessionsOfUser :exec
DELETE FROM oidc_sessions WHERE user_id = $1;
