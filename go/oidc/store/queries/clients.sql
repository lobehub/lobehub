-- name: GetClient :one
SELECT * FROM oidc_clients WHERE id = $1;

-- name: GetOwnedClient :one
-- An app in a workspace belongs to the workspace, whoever created it.
SELECT * FROM oidc_clients
WHERE id = @id
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN workspace_id IS NULL AND user_id = @user_id
    ELSE workspace_id = sqlc.narg(workspace_id) END;

-- name: ListOwnedClients :many
SELECT * FROM oidc_clients
WHERE CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN workspace_id IS NULL AND user_id = @user_id
    ELSE workspace_id = sqlc.narg(workspace_id) END
ORDER BY created_at DESC;

-- name: CreateClient :one
INSERT INTO oidc_clients (
  id, name, description, client_secret, redirect_uris, grants, response_types, scopes,
  token_endpoint_auth_method, application_type, client_uri, logo_uri, policy_uri, tos_uri,
  is_first_party, user_id, workspace_id, enabled, issuer_migrated_at
) VALUES (
  @id, @name, @description, @client_secret, @redirect_uris::text[], @grants::text[], @response_types::text[], @scopes::text[],
  @token_endpoint_auth_method, @application_type, @client_uri, @logo_uri, @policy_uri, @tos_uri,
  false, @user_id, @workspace_id, @enabled,
  CASE WHEN @at_public_url::boolean THEN now() END
) RETURNING *;

-- name: UpdateClient :exec
-- Only the settings that are given change. An empty logo removes it.
UPDATE oidc_clients SET
  name = coalesce(sqlc.narg(name), name),
  description = coalesce(sqlc.narg(description), description),
  logo_uri = CASE WHEN sqlc.narg(logo_uri)::text IS NULL THEN logo_uri ELSE nullif(sqlc.narg(logo_uri), '') END,
  redirect_uris = coalesce(sqlc.narg(redirect_uris)::text[], redirect_uris),
  scopes = coalesce(sqlc.narg(scopes)::text[], scopes),
  updated_at = now()
WHERE id = @id;

-- name: SetClientEnabled :exec
UPDATE oidc_clients SET enabled = $2, updated_at = now() WHERE id = $1;

-- name: SetClientIssuerMigrated :exec
UPDATE oidc_clients SET issuer_migrated_at = now(), updated_at = now() WHERE id = $1;

-- name: SetClientSecret :exec
UPDATE oidc_clients SET client_secret = $2, updated_at = now() WHERE id = $1;

-- name: StampClientLastUsed :exec
UPDATE oidc_clients SET last_used_at = now(), updated_at = now() WHERE id = $1;

-- name: DeleteClient :exec
DELETE FROM oidc_clients WHERE id = $1;

-- name: DeleteConsentsOfClient :exec
DELETE FROM oidc_consents WHERE client_id = $1;
