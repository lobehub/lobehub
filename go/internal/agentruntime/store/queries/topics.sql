-- name: TopicAnswerUsage :many
SELECT provider, model, count(*)::bigint AS answers,
  coalesce(sum((metadata -> 'performance' ->> 'duration')::numeric), 0)::float8 AS duration_ms,
  jsonb_strip_nulls(jsonb_build_object(
    'cost', sum((coalesce(usage, metadata -> 'usage') ->> 'cost')::numeric),
    'totalInputTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'totalInputTokens')::numeric),
    'totalOutputTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'totalOutputTokens')::numeric),
    'totalTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'totalTokens')::numeric),
    'inputTextTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputTextTokens')::numeric),
    'inputImageTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputImageTokens')::numeric),
    'inputAudioTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputAudioTokens')::numeric),
    'inputVideoTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputVideoTokens')::numeric),
    'inputCitationTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputCitationTokens')::numeric),
    'inputToolTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputToolTokens')::numeric),
    'inputCachedTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputCachedTokens')::numeric),
    'inputCacheMissTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputCacheMissTokens')::numeric),
    'inputWriteCacheTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputWriteCacheTokens')::numeric),
    'inputWriteCacheTokens1h', sum((coalesce(usage, metadata -> 'usage') ->> 'inputWriteCacheTokens1h')::numeric),
    'inputCachedTextTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputCachedTextTokens')::numeric),
    'inputCachedImageTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputCachedImageTokens')::numeric),
    'inputCachedAudioTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputCachedAudioTokens')::numeric),
    'inputCachedVideoTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'inputCachedVideoTokens')::numeric),
    'outputTextTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'outputTextTokens')::numeric),
    'outputImageTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'outputImageTokens')::numeric),
    'outputAudioTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'outputAudioTokens')::numeric),
    'outputReasoningTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'outputReasoningTokens')::numeric),
    'acceptedPredictionTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'acceptedPredictionTokens')::numeric),
    'rejectedPredictionTokens', sum((coalesce(usage, metadata -> 'usage') ->> 'rejectedPredictionTokens')::numeric)
  ))::jsonb AS totals
FROM messages
WHERE topic_id = @topic_id
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN user_id = @user_id AND workspace_id IS NULL
    ELSE workspace_id = sqlc.narg(workspace_id) END
  AND is_deleted IS NOT TRUE
  AND role = 'assistant'
  AND (usage IS NOT NULL OR jsonb_exists(metadata, 'usage'))
  AND coalesce(metadata ->> 'copied', '') <> 'true'
GROUP BY provider, model;

-- name: TopicOperationUsage :many
SELECT provider, model,
  coalesce(usage -> 'tools', 'null')::jsonb AS tools_usage,
  coalesce(usage -> 'humanInteraction', 'null')::jsonb AS human_interaction,
  coalesce(cost -> 'tools', 'null')::jsonb AS tools_cost,
  coalesce(cost IS NOT NULL AND NOT jsonb_exists(cost, 'llm'), false)::bool AS lump_sum,
  coalesce((cost ->> 'total')::numeric, 0)::float8 AS cost_total
FROM agent_operations
WHERE topic_id = @topic_id
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN user_id = @user_id AND workspace_id IS NULL
    ELSE workspace_id = sqlc.narg(workspace_id) END
  AND (usage IS NOT NULL OR cost IS NOT NULL);

-- name: SaveTopicUsage :exec
-- Recency comes from the messages, so this must not touch updated_at.
UPDATE topics SET
  usage = @usage,
  cost = @cost,
  total_cost = @total_cost,
  total_input_tokens = @total_input_tokens,
  total_output_tokens = @total_output_tokens,
  total_tokens = @total_tokens
WHERE id = @id;

-- name: HeldTopicRevision :one
-- The history revision of a branch, for the turn that holds it.
SELECT coalesce((metadata #>> '{turnBranch,historyRev}')::bigint, 0)::bigint FROM topics
WHERE id = @id AND metadata #>> '{turnBranch,activeTurnId}' = @operation_id::text;

-- name: HeldThreadRevision :one
SELECT coalesce((metadata #>> '{turnBranch,historyRev}')::bigint, 0)::bigint FROM threads
WHERE id = @id AND metadata #>> '{turnBranch,activeTurnId}' = @operation_id::text;

-- name: SettleTopic :exec
-- Stores the usage and lets go of the topic in one write. Only the turn that
-- holds the running mark or the branch drops it. A user who changed the status
-- meanwhile keeps it.
UPDATE topics SET
  usage = @usage,
  cost = @cost,
  total_cost = @total_cost,
  total_input_tokens = @total_input_tokens,
  total_output_tokens = @total_output_tokens,
  total_tokens = @total_tokens,
  metadata = CASE WHEN metadata #>> '{turnBranch,activeTurnId}' = @operation_id::text
    THEN jsonb_set(metadata, '{turnBranch}', (metadata -> 'turnBranch') || jsonb_build_object(
      'activeTurnId', NULL,
      'historyRev', @history_rev::bigint,
      'tailMessageId', coalesce(sqlc.narg(tail_message_id)::text, metadata #>> '{turnBranch,tailMessageId}')))
    ELSE metadata END
    || CASE WHEN metadata #>> '{runningOperation,operationId}' = @operation_id::text
    THEN jsonb_build_object('lastSettledOperationId', @operation_id::text, 'runningOperation', NULL)
    ELSE '{}' END,
  status = CASE WHEN metadata #>> '{runningOperation,operationId}' = @operation_id::text AND status IN ('running', 'waitingForHuman')
    THEN @status::text ELSE status END,
  updated_at = CASE WHEN metadata #>> '{runningOperation,operationId}' = @operation_id::text
    THEN greatest(updated_at, clock_timestamp()) ELSE updated_at END
WHERE id = @id;

-- name: ReleaseTopic :exec
-- SettleTopic without the usage, which stays as it is.
UPDATE topics SET
  metadata = CASE WHEN metadata #>> '{turnBranch,activeTurnId}' = @operation_id::text
    THEN jsonb_set(metadata, '{turnBranch}', (metadata -> 'turnBranch') || jsonb_build_object(
      'activeTurnId', NULL,
      'historyRev', @history_rev::bigint,
      'tailMessageId', coalesce(sqlc.narg(tail_message_id)::text, metadata #>> '{turnBranch,tailMessageId}')))
    ELSE metadata END
    || CASE WHEN metadata #>> '{runningOperation,operationId}' = @operation_id::text
    THEN jsonb_build_object('lastSettledOperationId', @operation_id::text, 'runningOperation', NULL)
    ELSE '{}' END,
  status = CASE WHEN metadata #>> '{runningOperation,operationId}' = @operation_id::text AND status IN ('running', 'waitingForHuman')
    THEN @status::text ELSE status END,
  updated_at = CASE WHEN metadata #>> '{runningOperation,operationId}' = @operation_id::text
    THEN greatest(updated_at, clock_timestamp()) ELSE updated_at END
WHERE id = @id;

-- name: ReleaseThreadBranch :exec
UPDATE threads SET metadata = jsonb_set(metadata, '{turnBranch}', (metadata -> 'turnBranch') || jsonb_build_object(
  'activeTurnId', NULL,
  'historyRev', @history_rev::bigint,
  'tailMessageId', coalesce(sqlc.narg(tail_message_id)::text, metadata #>> '{turnBranch,tailMessageId}')))
WHERE id = @id AND metadata #>> '{turnBranch,activeTurnId}' = @operation_id::text;

-- name: ReadThreadRun :one
SELECT metadata FROM threads
WHERE id = @id AND status = 'processing' AND metadata ->> 'operationId' = @operation_id::text;

-- name: SettleThread :exec
UPDATE threads SET status = @status, metadata = metadata || @fields::jsonb, updated_at = now()
WHERE id = @id;
