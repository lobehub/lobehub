-- name: LockTopic :one
-- Readers of a topic insert messages that reference it, so do not block them.
SELECT id FROM topics
WHERE id = @id
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN user_id = @user_id AND workspace_id IS NULL
    ELSE workspace_id = sqlc.narg(workspace_id) END
FOR UPDATE;

-- name: LockThread :one
SELECT id FROM threads WHERE id = @id AND topic_id = @topic_id FOR UPDATE;

-- name: LockOperation :one
SELECT status, coalesce((metadata #>> '{turn,epoch}')::bigint, 0)::bigint AS epoch,
  coalesce(metadata #>> '{turn,commitId}', '')::text AS commit_id,
  coalesce((metadata #>> '{turn,committedRev}')::bigint, 0)::bigint AS committed_rev
FROM agent_operations WHERE id = @id FOR UPDATE;

-- name: ReadOperation :one
SELECT status, coalesce(metadata #>> '{turn,commitId}', '')::text AS commit_id,
  coalesce((metadata #>> '{turn,committedRev}')::bigint, 0)::bigint AS committed_rev
FROM agent_operations WHERE id = @id;

-- name: ClaimOperation :one
-- A larger epoch takes over. Repeating the same claim changes nothing.
UPDATE agent_operations SET
  metadata = jsonb_set(coalesce(metadata, '{}'), '{turn}',
    coalesce(metadata -> 'turn', '{}') || jsonb_build_object('epoch', @epoch::bigint)),
  status = 'running',
  completion_reason = NULL,
  updated_at = now()
WHERE id = @id
  AND status IN ('running', 'waiting_for_human', 'waiting_for_async_tool', 'waiting_for_client')
  AND coalesce((metadata #>> '{turn,epoch}')::bigint, 0) <= @epoch::bigint
RETURNING id, user_id, workspace_id, agent_id, topic_id, thread_id, chat_group_id,
  parent_operation_id, model, provider, started_at, created_at;

-- name: TouchOperation :execrows
UPDATE agent_operations SET updated_at = now()
WHERE id = @id AND status = 'running' AND (metadata #>> '{turn,epoch}')::bigint = @epoch::bigint;

-- name: SaveProgress :exec
UPDATE agent_operations SET
  step_count = @step_count,
  llm_calls = @llm_calls,
  tool_calls = @tool_calls,
  total_cost = @total_cost,
  total_input_tokens = @total_input_tokens,
  total_output_tokens = @total_output_tokens,
  total_tokens = @total_tokens,
  updated_at = now()
WHERE id = @id;

-- name: ParkOperation :exec
UPDATE agent_operations SET
  status = @status,
  completion_reason = @status,
  step_count = @step_count,
  llm_calls = @llm_calls,
  tool_calls = @tool_calls,
  processing_time_ms = @processing_time_ms,
  total_cost = @total_cost,
  total_input_tokens = @total_input_tokens,
  total_output_tokens = @total_output_tokens,
  total_tokens = @total_tokens,
  usage = @usage,
  cost = @cost,
  interruption = @interruption,
  trace_s3_key = @trace_s3_key,
  updated_at = now()
WHERE id = @id;

-- name: FinishOperation :exec
UPDATE agent_operations SET
  status = @status,
  completion_reason = @completion_reason,
  completed_at = @completed_at,
  step_count = @step_count,
  llm_calls = @llm_calls,
  tool_calls = @tool_calls,
  human_interventions = @human_interventions,
  human_waiting_time_ms = @human_waiting_time_ms,
  processing_time_ms = @processing_time_ms,
  total_cost = @total_cost,
  total_input_tokens = @total_input_tokens,
  total_output_tokens = @total_output_tokens,
  total_tokens = @total_tokens,
  usage = @usage,
  cost = @cost,
  error = @error,
  interruption = @interruption,
  force_finish = @force_finish,
  model = coalesce(sqlc.narg(model), model),
  provider = coalesce(sqlc.narg(provider), provider),
  trace_s3_key = @trace_s3_key,
  metadata = jsonb_set(coalesce(metadata, '{}'), '{turn}',
    coalesce(metadata -> 'turn', '{}') || @turn_metadata::jsonb),
  updated_at = @completed_at
WHERE id = @id;

-- name: EndOperation :exec
-- The end by itself, for one whose details the database refuses. What was stored
-- about the operation before stays.
UPDATE agent_operations SET
  status = @status,
  completion_reason = @completion_reason,
  completed_at = @completed_at,
  error = @error,
  trace_s3_key = @trace_s3_key,
  metadata = jsonb_set(coalesce(metadata, '{}'), '{turn}',
    coalesce(metadata -> 'turn', '{}') || @turn_metadata::jsonb),
  updated_at = @completed_at
WHERE id = @id;

-- name: SumChildUsage :one
-- Children already carry their own children. A turn that an approval started
-- is its own work, even though it links back to this one.
SELECT
  coalesce(sum(llm_calls), 0)::bigint AS llm_calls,
  coalesce(sum(tool_calls), 0)::bigint AS tool_calls,
  coalesce(sum(total_cost), 0)::float8 AS total_cost,
  coalesce(sum(total_input_tokens), 0)::bigint AS total_input_tokens,
  coalesce(sum(total_output_tokens), 0)::bigint AS total_output_tokens,
  coalesce(sum(total_tokens), 0)::bigint AS total_tokens
FROM agent_operations
WHERE parent_operation_id = @parent_id
  AND NOT coalesce(jsonb_exists(metadata -> 'turn', 'originActionId'), false);
