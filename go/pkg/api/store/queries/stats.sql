-- The conditions of each query are those of MessageStatsQueries in
-- packages/database/src/models/message/stats.ts, and have to change with them.
--
-- PostgreSQL decides the CASE before it plans, so the indexes of both branches
-- are used.

-- name: RankModels :many
SELECT messages.model::text AS model, count(messages.id) AS count
FROM messages
WHERE CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN messages.workspace_id IS NULL AND messages.user_id = @user_id
    ELSE messages.workspace_id = sqlc.narg(workspace_id) END
  AND messages.is_deleted IS NOT TRUE
  AND (messages.topic_id IS NULL OR EXISTS (
    SELECT FROM topics
    WHERE topics.id = messages.topic_id
      AND topics.is_deleted IS NOT TRUE
      AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
        THEN topics.workspace_id IS NULL AND topics.user_id = @user_id
        ELSE topics.workspace_id = sqlc.narg(workspace_id) AND (
          topics.visibility IS NULL OR topics.visibility = 'public'
          OR (topics.visibility IN ('private', 'owner') AND topics.user_id = @user_id)) END))
  AND NOT EXISTS (
    SELECT FROM topics WHERE topics.id = messages.topic_id AND topics.sender_id IS NOT NULL)
  AND messages.model IS NOT NULL
  AND COALESCE(messages.metadata ->> 'copied', '') <> 'true'
GROUP BY messages.model
ORDER BY count DESC, messages.model
LIMIT @max_rows;

-- name: CountMessagesByDay :many
SELECT to_char(messages.created_at, 'YYYY-MM-DD') AS day, count(messages.id) AS count
FROM messages
WHERE CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN messages.workspace_id IS NULL AND messages.user_id = @user_id
    ELSE messages.workspace_id = sqlc.narg(workspace_id) END
  AND messages.is_deleted IS NOT TRUE
  AND (messages.topic_id IS NULL OR EXISTS (
    SELECT FROM topics
    WHERE topics.id = messages.topic_id
      AND topics.is_deleted IS NOT TRUE
      AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
        THEN topics.workspace_id IS NULL AND topics.user_id = @user_id
        ELSE topics.workspace_id = sqlc.narg(workspace_id) AND (
          topics.visibility IS NULL OR topics.visibility = 'public'
          OR (topics.visibility IN ('private', 'owner') AND topics.user_id = @user_id)) END))
  AND NOT EXISTS (
    SELECT FROM topics WHERE topics.id = messages.topic_id AND topics.sender_id IS NOT NULL)
  AND messages.created_at >= @since AND messages.created_at <= @until
GROUP BY day;

-- name: SumTokensByDay :many
SELECT to_char(messages.created_at, 'YYYY-MM-DD') AS day,
  COALESCE(SUM((COALESCE(messages.usage, messages.metadata -> 'usage') ->> 'totalTokens')::numeric), 0)::bigint AS tokens
FROM messages
WHERE CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN messages.workspace_id IS NULL AND messages.user_id = @user_id
    ELSE messages.workspace_id = sqlc.narg(workspace_id) END
  AND messages.is_deleted IS NOT TRUE
  AND (messages.topic_id IS NULL OR EXISTS (
    SELECT FROM topics
    WHERE topics.id = messages.topic_id
      AND topics.is_deleted IS NOT TRUE
      AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
        THEN topics.workspace_id IS NULL AND topics.user_id = @user_id
        ELSE topics.workspace_id = sqlc.narg(workspace_id) AND (
          topics.visibility IS NULL OR topics.visibility = 'public'
          OR (topics.visibility IN ('private', 'owner') AND topics.user_id = @user_id)) END))
  AND NOT EXISTS (
    SELECT FROM topics WHERE topics.id = messages.topic_id AND topics.sender_id IS NOT NULL)
  AND messages.role = 'assistant'
  AND COALESCE(messages.metadata ->> 'copied', '') <> 'true'
  AND messages.created_at >= @since AND messages.created_at <= @until
GROUP BY day;
