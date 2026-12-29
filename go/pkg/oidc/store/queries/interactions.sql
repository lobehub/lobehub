-- name: GetInteraction :one
SELECT * FROM oidc_interactions WHERE id = $1;

-- name: DeleteInteraction :execrows
-- No rows when another request was faster.
DELETE FROM oidc_interactions WHERE id = $1;

-- name: UpdateInteraction :execrows
-- No rows when the browser has already gone on, which must not bring it back.
UPDATE oidc_interactions SET data = @data, updated_at = now() WHERE id = @id;

-- name: SaveInteraction :exec
INSERT INTO oidc_interactions (id, data, expires_at)
VALUES (@id, @data, @expires_at)
ON CONFLICT (id) DO UPDATE SET
  data = excluded.data,
  expires_at = excluded.expires_at,
  updated_at = now();
