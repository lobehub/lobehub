-- name: ReadProviderVault :one
SELECT coalesce(key_vaults, '')::text AS vault FROM ai_providers WHERE _id = @row_id;

-- name: LockProviderVault :one
SELECT coalesce(key_vaults, '')::text AS vault FROM ai_providers WHERE _id = @row_id FOR UPDATE;

-- name: SaveProviderVault :exec
UPDATE ai_providers SET key_vaults = @vault, updated_at = now() WHERE _id = @row_id;
