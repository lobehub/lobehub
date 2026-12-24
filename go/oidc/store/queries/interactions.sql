-- name: GetInteraction :one
SELECT * FROM oidc_interactions WHERE id = $1;

-- name: DeleteInteraction :exec
DELETE FROM oidc_interactions WHERE id = $1;

-- name: SaveInteraction :exec
INSERT INTO oidc_interactions (id, data, expires_at)
VALUES (@id, @data, @expires_at)
ON CONFLICT (id) DO UPDATE SET
  data = excluded.data,
  expires_at = excluded.expires_at,
  updated_at = now();
