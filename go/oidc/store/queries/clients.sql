-- name: CountEnabledClients :one
-- A client that was never switched off or on has no value.
SELECT count(*) FROM oidc_clients WHERE enabled IS NOT FALSE;
