-- What a worker may do in LobeHub's database. Create the role first, then run
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f internal/agentruntime/store/grants.sql
-- as the owner of the tables. Replace lobehub_agent_runtime if the role has another
-- name. Billing and approval records stay out of reach: LobeHub writes those.

GRANT SELECT, INSERT, UPDATE ON messages, message_plugins, messages_files TO lobehub_agent_runtime;
-- A placeholder that never got a reply, and summaries that were replaced.
GRANT DELETE ON messages TO lobehub_agent_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON message_groups TO lobehub_agent_runtime;
GRANT SELECT, UPDATE ON agent_operations, topics, threads TO lobehub_agent_runtime;

-- Refreshed OAuth tokens go back to the provider they came from.
GRANT SELECT (_id, key_vaults), UPDATE (key_vaults, updated_at) ON ai_providers TO lobehub_agent_runtime;

-- Who may use a conversation, its agent and its device.
GRANT SELECT ON
  agent_shares, agents, chat_groups, chat_groups_agents, devices, files,
  rbac_permissions, rbac_role_permissions, rbac_roles, rbac_user_roles,
  resource_permissions, topic_shares, workspace_members, workspace_user_settings,
  workspaces
TO lobehub_agent_runtime;
-- Who was let in to a share by card, and which accounts are banned.
GRANT SELECT (share_id, user_id, revoked_at) ON agent_share_grants TO lobehub_agent_runtime;
GRANT SELECT (id, banned, ban_expires) ON users TO lobehub_agent_runtime;
-- A file is told which message it belongs to, unless it was put somewhere else.
GRANT UPDATE (metadata, ref_id, ref_type, updated_at) ON files TO lobehub_agent_runtime;
GRANT SELECT (file_id) ON agents_files, knowledge_base_files TO lobehub_agent_runtime;

-- Triggers on messages, topics and files note what the search has to index again.
-- They act with the rights of the worker that writes the row.
GRANT
  INSERT (entity, document_id, priority), SELECT (entity, document_id, priority),
  UPDATE (attempts, available_at, dead_at, last_error, locked_until, priority, revision, updated_at)
  ON fts_search_sync_outbox TO lobehub_agent_runtime;
GRANT USAGE ON SEQUENCE fts_search_sync_revision_seq TO lobehub_agent_runtime;

-- Which tools the user turned off. The credentials of connectors stay out of
-- reach.
GRANT SELECT (id, user_id, workspace_id, agent_id, identifier, mcp_server_url, mcp_connection_type, metadata, visibility)
  ON user_connectors TO lobehub_agent_runtime;
GRANT SELECT (user_connector_id, user_id, workspace_id, tool_name, permission, metadata)
  ON user_connector_tools TO lobehub_agent_runtime;

-- What a turn may still read of its context: whose it is, where it is, who sees it and whether it
-- was deleted. `file_type` tells a folder. Of `metadata` the queries only look whether there is a key
-- `agentShare`, which marks what a visitor of a shared agent made. But that column also has other
-- content of users, like the to-do items of a plan, and a right is always for the whole column.
-- Without one of these rights, LobeHub Server is asked about that kind of source, so they can also be
-- granted later.
GRANT SELECT (id, user_id, workspace_id, visibility, is_deleted, file_id, file_type, metadata) ON documents TO lobehub_agent_runtime;
GRANT SELECT (id, user_id, workspace_id, agent_id, document_id, access_self, deleted_at, updated_at) ON agent_documents TO lobehub_agent_runtime;
GRANT SELECT (id, user_id, workspace_id, visibility, is_deleted) ON knowledge_bases, projects TO lobehub_agent_runtime;
GRANT SELECT (id, user_id, workspace_id, visibility, is_deleted, project_id) ON goals TO lobehub_agent_runtime;
GRANT SELECT (id, created_by_user_id, workspace_id, visibility, is_deleted) ON tasks TO lobehub_agent_runtime;
