-- name: ListPasskeys :many
SELECT "credentialID" AS id, COALESCE(name, '')::text AS name, COALESCE("rpId", '')::text AS rp_id
FROM passkey
WHERE "userId" = @user_id
ORDER BY "createdAt", passkey.id;
