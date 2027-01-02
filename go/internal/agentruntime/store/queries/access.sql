-- name: ReadAccess :one
-- What decides whether the people of a turn may still use it.
SELECT
  EXISTS (
    SELECT 1 FROM topics t
    WHERE t.id = @topic_id AND t.is_deleted IS NOT TRUE
      AND (sqlc.narg(visitor_id)::text IS NULL OR t.sender_id = sqlc.narg(visitor_id))
      AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
        THEN t.workspace_id IS NULL AND t.user_id = @user_id
        ELSE t.workspace_id = sqlc.narg(workspace_id) END
  ) AS topic,
  EXISTS (
    SELECT 1 FROM agents a
    WHERE a.id = @agent_id AND a.is_deleted IS NOT TRUE
      AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
        THEN a.workspace_id IS NULL AND a.user_id = @user_id
        ELSE a.workspace_id = sqlc.narg(workspace_id) END
  ) AS agent,
  -- The agents of one owner may work in the topics of each other. A visitor only came
  -- for the one that is shared: with a sub-agent of it, a group, or an agent that was
  -- mentioned and answers in a thread of its own.
  (sqlc.narg(visitor_id)::text IS NULL OR @child::boolean OR EXISTS (
    SELECT 1 FROM topics t
    WHERE t.id = @topic_id AND (t.agent_id = @agent_id OR t.group_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM threads h WHERE h.id = sqlc.narg(thread_id) AND h.topic_id = t.id AND h.agent_id = @agent_id))
  ))::boolean AS paired,
  (sqlc.narg(thread_id)::text IS NULL OR EXISTS (
    SELECT 1 FROM threads h
    WHERE h.id = sqlc.narg(thread_id) AND h.topic_id = @topic_id AND h.is_deleted IS NOT TRUE
      AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
        THEN h.workspace_id IS NULL AND h.user_id = @user_id
        ELSE h.workspace_id = sqlc.narg(workspace_id) END
  ))::boolean AS thread,
  -- Whom the share of this run lets in, or nothing when it is gone. Whoever made the
  -- agent may also try it as a visitor while the share is paused.
  coalesce((
    SELECT CASE WHEN a.user_id = sqlc.narg(visitor_id) THEN 'creator' ELSE s.visibility END
    FROM agent_shares s JOIN agents a ON a.id = s.agent_id AND a.is_deleted IS NOT TRUE
    WHERE s.id::text = sqlc.narg(share_id) AND (s.agent_id = @agent_id
      -- A sub-agent works for the agent that is shared.
      OR @child::boolean AND s.agent_id = (SELECT t.agent_id FROM topics t WHERE t.id = @topic_id))
  ), '')::text AS share;

-- name: ReadShareGrant :one
-- Whether the owner of a `card` share let this visitor in, and still does. It is a
-- query of its own because a statement needs every right it names: a worker without
-- this one can still run everything else.
SELECT EXISTS (
  SELECT 1 FROM agent_share_grants
  WHERE share_id = @share_id AND user_id = @visitor_id AND revoked_at IS NULL
);

-- name: ReadBan :one
-- Whether an account is banned now. It is a query of its own like ReadShareGrant.
SELECT EXISTS (
  SELECT 1 FROM users WHERE id = @user_id AND banned AND (ban_expires IS NULL OR ban_expires > now())
);

-- name: ReadWorkspaceAccess :many
-- The agents and groups a turn uses in a workspace, with what decides whether
-- a member may use each of them.
WITH member AS (
  SELECT m.role FROM workspace_members m
  WHERE m.workspace_id = @workspace_id AND m.user_id = @user_id AND m.deleted_at IS NULL
), codes AS (
  -- Grants of the whole deployment. Those of a workspace follow from the role.
  SELECT p.code FROM rbac_user_roles u
  JOIN rbac_roles r ON r.id = u.role_id AND r.is_active
  JOIN rbac_role_permissions rp ON rp.role_id = r.id
  JOIN rbac_permissions p ON p.id = rp.permission_id AND p.is_active
  WHERE u.user_id = @user_id AND u.workspace_id IS NULL AND (u.expires_at IS NULL OR u.expires_at > now())
    AND p.code IN ('ai_model:invoke:all', 'ai_model:invoke:owner', 'agent:update:all')
), agent AS (
  SELECT @agent_id::text AS id
  -- Whoever works in the topic of another agent also needs that one.
  UNION SELECT t.agent_id FROM topics t WHERE (@child::boolean OR t.group_id IS NULL) AND t.id = @topic_id AND t.agent_id IS NOT NULL
), used AS (
  SELECT 'agent' AS type, agent.id FROM agent
  UNION SELECT 'agentGroup', sqlc.narg(group_id)::text WHERE sqlc.narg(group_id)::text IS NOT NULL
  UNION SELECT 'agentGroup', g.chat_group_id FROM chat_groups_agents g
    JOIN agent ON agent.id = g.agent_id JOIN agents a ON a.id = g.agent_id
    WHERE g.workspace_id = @workspace_id AND a.virtual AND a.is_deleted IS NOT TRUE
)
SELECT used.type::text AS type, used.id::text AS id,
  coalesce(coalesce(a.workspace_id, g.workspace_id) = @workspace_id
    AND (coalesce(a.visibility, g.visibility) <> 'private' OR coalesce(a.user_id, g.user_id) = @user_id), false)::boolean AS visible,
  coalesce(coalesce(a.user_id, g.user_id) = @user_id, false)::boolean AS creator,
  coalesce((SELECT role FROM member), '')::text AS role,
  ARRAY(SELECT code FROM codes)::text[] AS codes,
  coalesce((SELECT p.access_level FROM resource_permissions p
    WHERE p.workspace_id = @workspace_id AND p.resource_type = used.type AND p.resource_id = used.id AND p.user_id IS NULL LIMIT 1), '')::text AS level,
  coalesce((SELECT p.access_level FROM resource_permissions p
    WHERE p.workspace_id = @workspace_id AND p.resource_type = used.type AND p.resource_id = used.id AND p.user_id = @user_id LIMIT 1), '')::text AS granted
FROM used
LEFT JOIN agents a ON used.type = 'agent' AND a.id = used.id AND a.is_deleted IS NOT TRUE
LEFT JOIN chat_groups g ON used.type = 'agentGroup' AND g.id = used.id AND g.is_deleted IS NOT TRUE;

-- name: ReadDevice :one
-- Who enrolled a device that a user can see. Their own comes first.
SELECT user_id, workspace_id, identity_source FROM devices
WHERE device_id = @device_id
  AND (user_id = @user_id AND workspace_id IS NULL
    OR workspace_id = sqlc.narg(workspace_id) AND (visibility <> 'private' OR user_id = @user_id))
ORDER BY workspace_id IS NOT NULL, user_id <> @user_id
LIMIT 1;

-- name: ReadConnectors :many
-- The connectors that a run could take a tool from, the best first, and what
-- its user set for the tool. Follows `connectorRunScope` and
-- `connectorRunRank`.
SELECT coalesce(c.agent_id = @agent_id::text OR c.metadata ->> 'mountedByAgentId' = @agent_id::text, false)::boolean AS bound,
  (c.agent_id IS NULL AND (c.visibility = 'private' OR sqlc.narg(workspace_id)::text IS NOT NULL AND c.workspace_id IS NULL))::boolean AS own,
  (coalesce(c.mcp_server_url, '') <> '' OR coalesce(c.mcp_connection_type, '') IN ('stdio', 'cloud'))::boolean AS callable,
  coalesce(p.permission, '')::text AS permission
FROM user_connectors c
LEFT JOIN user_connector_tools p ON p.user_connector_id = c.id AND p.tool_name = @api_name
  AND p.workspace_id IS NOT DISTINCT FROM c.workspace_id AND (c.workspace_id IS NOT NULL OR p.user_id = @user_id::text)
  AND coalesce(p.metadata ->> 'unavailable', '') <> 'true'
WHERE c.identifier = @identifier
  AND coalesce(c.metadata ->> 'agentEval', '') = ''
  AND (c.agent_id = @agent_id::text OR c.agent_id IS NULL AND coalesce(c.metadata ->> 'mountedByAgentId', '') IN (@agent_id::text, ''))
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN c.user_id = @user_id::text AND c.workspace_id IS NULL
    ELSE c.workspace_id = sqlc.narg(workspace_id) AND c.visibility = 'public'
      -- A private agent also has the private connectors of its owner, as long
      -- as nobody else reads the conversation.
      OR c.user_id = @user_id::text AND (c.workspace_id = sqlc.narg(workspace_id) AND c.visibility = 'private' OR c.workspace_id IS NULL)
        AND EXISTS (SELECT 1 FROM agents a
          WHERE a.id = @agent_id::text AND a.workspace_id = sqlc.narg(workspace_id) AND a.user_id = @user_id::text AND a.visibility = 'private')
        AND EXISTS (SELECT 1 FROM topics t
          WHERE t.id = @topic_id AND t.agent_id = @agent_id::text AND t.user_id = @user_id::text AND t.workspace_id = sqlc.narg(workspace_id)
            AND t.group_id IS NULL AND t.sender_id IS NULL AND (t.trigger IS NULL OR t.trigger NOT IN ('channel', 'agent_share', 'bot')))
        AND NOT EXISTS (SELECT 1 FROM topic_shares s WHERE s.topic_id = @topic_id AND s.visibility <> 'private')
    END
ORDER BY c.agent_id IS NOT NULL DESC, bound DESC,
  CASE WHEN sqlc.narg(workspace_id)::text IS NULL THEN 0 WHEN c.workspace_id IS NULL THEN 1 WHEN c.visibility = 'private' THEN 2 ELSE 0 END DESC,
  c.id;

-- name: ReadToolPolicy :one
-- What the user may have changed about the tools of a run since it started.
SELECT a.plugins, a.visibility, a.agency_config, coalesce(a.chat_config ->> 'toolMode', '')::text AS tool_mode,
  coalesce(t.metadata ->> 'boundDeviceId', '')::text AS pinned,
  (SELECT s.preference -> 'agentDeviceOverrides' -> a.id FROM workspace_user_settings s
    WHERE s.workspace_id = sqlc.narg(workspace_id)::text AND s.user_id = @user_id)::jsonb AS override
FROM agents a JOIN topics t ON t.id = @topic_id
WHERE a.id = @agent_id;
