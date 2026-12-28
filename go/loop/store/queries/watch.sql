-- name: UnfinishedOperations :many
-- The turns of this engine that the database believes to be running or waiting.
-- Their IDs tell the engine, by the rule in packages/const/src/operationId.
-- Pages follow the order of the index on status and creation time. Deployments
-- can share a database, and each has its own execution state. LobeHub writes the
-- deployment with every turn; a record without one belongs to none, here as in
-- its own scan (turn/scan.ts).
SELECT id, created_at, coalesce((metadata #>> '{loop,epoch}')::bigint, 0)::bigint AS epoch
FROM agent_operations
WHERE status = @status::text
  AND id ~ '^op_[0-9]{13}_[!-~]+_go_[0-9a-f]{16,64}$'
  AND topic_id IS NOT NULL
  AND metadata #>> '{loop,deploymentId}' = @deployment::text
  AND created_at < @before AND created_at >= @after_time
  AND (created_at > @after_time OR id > @after_id)
ORDER BY created_at, id
LIMIT @page;

-- name: ReadStanding :many
-- What became of the operations of some turns. A conversation that is deleted
-- leaves the operation without its topic.
SELECT id, status, topic_id, trace_s3_key FROM agent_operations WHERE id = ANY(@ids::text[]);

-- name: ReadRemains :one
SELECT o.id, o.status, o.user_id, o.workspace_id, o.agent_id, o.topic_id, o.thread_id, o.chat_group_id,
  o.parent_operation_id, o.trigger, coalesce(o.model, '')::text AS model, coalesce(o.provider, '')::text AS provider,
  coalesce((o.metadata #>> '{loop,epoch}')::bigint, 0)::bigint AS epoch,
  coalesce((o.metadata #>> '{loop,generation}')::bigint, 0)::bigint AS generation,
  coalesce(o.metadata #>> '{loop,parentDispatchId}', '')::text AS parent_dispatch_id,
  coalesce(o.metadata #>> '{loop,agentShare,shareId}', '')::text AS share_id,
  coalesce(o.step_count, 0)::int AS step_count, coalesce(o.llm_calls, 0)::int AS llm_calls,
  coalesce(o.tool_calls, 0)::int AS tool_calls, coalesce(o.total_cost, 0)::float8 AS total_cost,
  coalesce(o.total_input_tokens, 0)::bigint AS total_input_tokens,
  coalesce(o.total_output_tokens, 0)::bigint AS total_output_tokens,
  coalesce(o.total_tokens, 0)::bigint AS total_tokens,
  coalesce(o.human_interventions, 0)::int AS human_interventions,
  coalesce(o.human_waiting_time_ms, 0)::bigint AS human_waiting_time_ms,
  o.usage, o.cost, coalesce(t.sender_id, '')::text AS sender_id
FROM agent_operations o LEFT JOIN topics t ON t.id = o.topic_id
WHERE o.id = @id;

-- name: LastAnswer :one
SELECT id FROM messages
WHERE topic_id = @topic_id AND role = 'assistant' AND metadata ->> 'operationId' = @operation_id::text
  AND is_deleted IS NOT TRUE
ORDER BY created_at DESC, id DESC
LIMIT 1;

-- name: OpenCalls :many
-- Tool messages without a result, by the same rules by which a repeated step
-- reads one back.
SELECT m.id
FROM messages m JOIN message_plugins p ON p.id = m.id
WHERE m.topic_id = @topic_id AND m.role = 'tool' AND m.is_deleted IS NOT TRUE
  AND coalesce(p.intervention ->> 'operationId', m.metadata ->> 'operationId') = @operation_id::text
  AND (p.intervention ->> 'status' = 'pending'
    OR coalesce(m.content, '') IN ('', '...') AND NOT jsonb_exists(coalesce(m.metadata, '{}'), 'toolExecutionTimeMs')
      AND (p.error IS NULL OR p.state ->> 'status' = 'pending'))
ORDER BY m.created_at, m.id;
