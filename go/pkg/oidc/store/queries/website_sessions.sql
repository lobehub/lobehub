-- name: GetWebsiteSessionUser :one
-- The column has no time zone. Better Auth writes UTC.
SELECT user_id FROM auth_sessions
WHERE token = @token AND expires_at > now() AT TIME ZONE 'UTC';
