-- name: GetDeviceCode :one
SELECT * FROM oidc_device_codes WHERE id = $1;

-- name: DeleteDeviceCode :exec
DELETE FROM oidc_device_codes WHERE id = $1;

-- name: GetDeviceCodeByUserCode :one
SELECT * FROM oidc_device_codes WHERE user_code = $1 LIMIT 1;

-- name: SaveDeviceCode :exec
INSERT INTO oidc_device_codes (id, data, expires_at, user_id, client_id, grant_id, user_code)
VALUES (@id, @data, @expires_at, sqlc.narg(user_id), @client_id, sqlc.narg(grant_id), sqlc.narg(user_code))
ON CONFLICT (id) DO UPDATE SET
  data = excluded.data,
  expires_at = excluded.expires_at,
  user_id = coalesce(excluded.user_id, oidc_device_codes.user_id),
  client_id = excluded.client_id,
  grant_id = coalesce(excluded.grant_id, oidc_device_codes.grant_id),
  user_code = coalesce(excluded.user_code, oidc_device_codes.user_code),
  updated_at = now();

-- name: AnswerDeviceCode :execrows
-- No rows when there is already an answer, or when someone else is giving one:
-- whoever resumes has to hold the code. The user column does not tell: Node fills it before the approval.
UPDATE oidc_device_codes SET
  data = @data,
  user_id = coalesce(sqlc.narg(user_id), user_id),
  grant_id = coalesce(sqlc.narg(grant_id), grant_id),
  updated_at = now()
WHERE id = @id
  AND consumed_at IS NULL
  AND coalesce(data ->> 'accountId', '') = ''
  AND coalesce(data ->> 'error', '') = ''
  AND CASE WHEN @resumed::boolean THEN coalesce(data ->> 'lobeClaim', '') = @claim::text
    ELSE coalesce(data ->> 'inFlight', 'false') = 'false' END;

-- name: ConsumeDeviceCode :execrows
-- No rows when another request was faster.
UPDATE oidc_device_codes SET consumed_at = now(), updated_at = now() WHERE id = $1 AND consumed_at IS NULL;

-- name: DeleteDeviceCodesOfUser :exec
DELETE FROM oidc_device_codes WHERE user_id = $1;

-- name: DeleteDeviceCodesOfGrant :exec
DELETE FROM oidc_device_codes WHERE grant_id = $1;

-- name: DeleteDeviceCodesOfClient :exec
DELETE FROM oidc_device_codes WHERE client_id = $1;
