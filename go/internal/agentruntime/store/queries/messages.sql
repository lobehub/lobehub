-- name: OpenAnswer :exec
INSERT INTO messages (id, role, content, parent_id, user_id, workspace_id, agent_id, group_id,
  topic_id, thread_id, model, provider, metadata)
VALUES (@id, 'assistant', @content, @parent_id, @user_id, @workspace_id, @agent_id, @group_id,
  @topic_id, @thread_id, @model, @provider, @metadata)
ON CONFLICT (id) DO NOTHING;

-- name: SaveAnswer :execrows
-- A null column argument keeps what is stored, as the previous engine does for
-- values it leaves undefined.
UPDATE messages SET
  content = coalesce(sqlc.narg(content), content),
  tools = coalesce(sqlc.narg(tools), tools),
  reasoning = coalesce(sqlc.narg(reasoning), reasoning),
  search = coalesce(sqlc.narg(search), search),
  usage = coalesce(sqlc.narg(usage), usage),
  error = sqlc.narg(error),
  metadata = coalesce(metadata, '{}') || @metadata::jsonb,
  model = coalesce(sqlc.narg(model), model),
  provider = coalesce(sqlc.narg(provider), provider),
  updated_at = now()
WHERE id = @id AND topic_id = @topic_id AND role = 'assistant' AND is_deleted IS NOT TRUE;

-- name: AttachFiles :exec
INSERT INTO messages_files (file_id, message_id, user_id, workspace_id)
SELECT f.id, @message_id, @user_id, sqlc.narg(workspace_id)
FROM files f
WHERE f.id = ANY(@file_ids::text[]) AND f.user_id = @user_id
  AND f.workspace_id IS NOT DISTINCT FROM sqlc.narg(workspace_id)
ON CONFLICT DO NOTHING;

-- name: BindFiles :exec
-- A file that was made for a message belongs to the first one that shows it. So
-- does a fresh upload that is library material only because nobody said what it
-- was for, unless it was put somewhere since. See bindFileRef of LobeHub.
UPDATE files f SET ref_type = 'message', ref_id = @message_id, metadata = f.metadata - 'refDefaulted', updated_at = now()
WHERE f.id = ANY(@file_ids::text[]) AND f.user_id = @user_id AND f.ref_id IS NULL
  AND (f.ref_type = 'message' OR (
    f.ref_type = 'library' AND f.metadata ->> 'refDefaulted' = 'true'
    AND f.created_at >= now() - interval '1 hour' AND f.parent_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM knowledge_base_files k WHERE k.file_id = f.id)
    AND NOT EXISTS (SELECT 1 FROM agents_files a WHERE a.file_id = f.id)));

-- name: OpenToolMessages :exec
INSERT INTO messages (id, role, content, parent_id, user_id, workspace_id, agent_id, group_id,
  topic_id, thread_id, metadata, created_at)
SELECT r.id, 'tool', r.content, @parent_id, @user_id, sqlc.narg(workspace_id), coalesce(r.agent_id, @agent_id) AS agent_id,
  sqlc.narg(group_id), @topic_id, sqlc.narg(thread_id), r.metadata,
  now() + r.position * interval '1 microsecond'
FROM jsonb_to_recordset(@rows::jsonb) AS r(id text, content text, metadata jsonb, position int, agent_id text)
ON CONFLICT (id) DO NOTHING;

-- name: OpenToolPlugins :exec
INSERT INTO message_plugins (id, tool_call_id, type, intervention, api_name, arguments, identifier,
  state, error, user_id, workspace_id)
SELECT r.id, r.tool_call_id, r.type, r.intervention, r.api_name, r.arguments, r.identifier,
  r.state, r.error, @user_id, sqlc.narg(workspace_id)
FROM jsonb_to_recordset(@rows::jsonb) AS r(id text, tool_call_id text, type text,
  intervention jsonb, api_name text, arguments text, identifier text, state jsonb, error jsonb)
ON CONFLICT (id) DO NOTHING;

-- name: LockMessage :exec
SELECT id FROM messages WHERE id = @id FOR UPDATE;

-- name: ToolIsAborted :one
SELECT EXISTS (SELECT 1 FROM message_plugins WHERE id = @id AND intervention ->> 'status' = 'aborted')::bool AS aborted;

-- name: SaveToolMessage :execrows
UPDATE messages SET
  content = @content,
  metadata = coalesce(metadata, '{}') || @metadata::jsonb,
  updated_at = now()
WHERE id = @id AND topic_id = @topic_id AND role = 'tool' AND is_deleted IS NOT TRUE;

-- name: SaveToolPlugin :exec
-- The tool may have stored state on this row while it ran, so a result adds to
-- it. Withheld results replace it.
UPDATE message_plugins SET
  state = CASE WHEN @replace_state::bool THEN sqlc.narg(state)::jsonb
    WHEN sqlc.narg(state)::jsonb IS NULL THEN state
    ELSE coalesce(state, '{}') || sqlc.narg(state)::jsonb END,
  error = coalesce(sqlc.narg(error), error),
  arguments = coalesce(sqlc.narg(arguments), arguments),
  intervention = CASE WHEN sqlc.narg(intervention)::jsonb IS NULL THEN intervention
    ELSE coalesce(intervention, '{}') || sqlc.narg(intervention)::jsonb END
WHERE id = @id;

-- name: CorrectCall :exec
UPDATE messages SET tools = (
  SELECT jsonb_agg(CASE WHEN tool ->> 'id' = @call_id::text
    THEN tool || jsonb_build_object('arguments', @arguments::text) ELSE tool END ORDER BY position)
  FROM jsonb_array_elements(tools) WITH ORDINALITY AS t(tool, position))
WHERE id = @id AND jsonb_typeof(tools) = 'array';

-- name: OpenUserMessage :exec
INSERT INTO messages (id, role, content, parent_id, user_id, workspace_id, agent_id, group_id,
  topic_id, thread_id, metadata, editor_data, created_at)
VALUES (@id, 'user', @content, @parent_id, @user_id, @workspace_id, @agent_id, @group_id,
  @topic_id, @thread_id, @metadata, @editor_data, @created_at)
ON CONFLICT (id) DO NOTHING;

-- name: DeleteEmptyAnswer :exec
DELETE FROM messages WHERE id = @id AND role = 'assistant' AND content IN ('', '...') AND tools IS NULL;
