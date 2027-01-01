-- Only Go reads and writes these tables; the schema is in
-- packages/database/src/schemas/deviceKey.ts.

-- name: DeleteExpiredChallenges :exec
DELETE FROM device_key_challenges WHERE user_id = @user_id AND expires_at <= now();

-- name: CreateChallenge :exec
INSERT INTO device_key_challenges (user_id, challenge, expires_at)
VALUES (@user_id, @challenge, now() + make_interval(secs => @seconds::float8));

-- name: RegisterDeviceKey :one
-- Uses the challenge up in the same statement, so that two requests cannot share
-- it. Without a usable one there is no row.
WITH used AS (
  DELETE FROM device_key_challenges c
  WHERE c.challenge = @challenge AND c.user_id = @user_id AND c.expires_at > now()
  RETURNING c.user_id
)
INSERT INTO device_keys (user_id, algorithm, public_key, name, platform, level, degraded_reason)
SELECT used.user_id, @algorithm::text, @public_key::text, @name::text, @platform::text, @level::text, sqlc.narg(degraded_reason)::text
FROM used
ON CONFLICT (user_id, public_key) DO UPDATE SET
  name = excluded.name,
  platform = excluded.platform,
  level = excluded.level,
  degraded_reason = excluded.degraded_reason,
  updated_at = now()
RETURNING public_key, name, platform, level, degraded_reason, created_at;

-- name: ListDeviceKeys :many
SELECT public_key, name, platform, level, degraded_reason, created_at
FROM device_keys
WHERE user_id = @user_id
ORDER BY created_at, id;

-- name: RemoveDeviceKey :exec
DELETE FROM device_keys WHERE user_id = @user_id AND public_key = @public_key;
