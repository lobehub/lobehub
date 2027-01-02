-- name: GetSender :one
-- Whether the user may still use LobeHub, and is in the workspace.
SELECT
  (COALESCE(u.banned, false) AND (u.ban_expires IS NULL OR u.ban_expires > now()))::boolean AS banned,
  u.sessions_revoked_at,
  EXISTS (
    SELECT 1 FROM workspace_members m
    WHERE m.workspace_id = @workspace_id::text AND m.user_id = u.id AND m.deleted_at IS NULL
  )::boolean AS is_member
FROM users u
WHERE u.id = @user_id;

-- name: GetSessionUser :one
-- Who has signed in to the website. The column has no time zone; Better Auth writes UTC.
SELECT user_id FROM auth_sessions
WHERE token = @token AND expires_at > now() AT TIME ZONE 'UTC';
