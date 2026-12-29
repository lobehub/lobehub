-- name: LockGroups :many
SELECT id FROM message_groups
WHERE id = ANY(@ids::text[]) AND topic_id = @topic_id AND type = 'compression'
ORDER BY id FOR UPDATE;

-- name: LockMembers :many
SELECT id, message_group_id, created_at FROM messages
WHERE topic_id = @topic_id AND thread_id IS NOT DISTINCT FROM sqlc.narg(thread_id)
  AND (id = ANY(@ids::text[]) OR message_group_id = ANY(@group_ids::text[]))
  AND is_deleted IS NOT TRUE
ORDER BY id FOR UPDATE;

-- name: ReadSummaries :many
SELECT g.id, g.content, g.metadata, array_agg(m.id ORDER BY m.created_at, m.id)::text[] AS message_ids
FROM message_groups g JOIN messages m ON m.message_group_id = g.id
WHERE m.topic_id = @topic_id AND m.id = ANY(@ids::text[]) AND g.type = 'compression'
GROUP BY g.id
ORDER BY min(m.created_at), g.id;

-- name: OpenGroup :exec
INSERT INTO message_groups (id, topic_id, user_id, workspace_id, type, content, description, metadata, created_at)
VALUES (@id, @topic_id, @user_id, @workspace_id, 'compression', @content, @description, @metadata, @created_at)
ON CONFLICT (id) DO NOTHING;

-- name: JoinGroup :exec
UPDATE messages SET message_group_id = @group_id::text, updated_at = now()
WHERE id = ANY(@ids::text[]) AND message_group_id IS NULL;

-- name: SaveGroup :execrows
UPDATE message_groups SET content = @content, updated_at = now() WHERE id = @id;

-- name: MoveMembers :exec
UPDATE messages SET message_group_id = @group_id::text, updated_at = now()
WHERE topic_id = @topic_id AND message_group_id = ANY(@source_ids::text[]);

-- name: LeaveGroup :exec
UPDATE messages SET message_group_id = NULL, updated_at = now() WHERE message_group_id = @group_id::text;

-- name: DeleteGroups :exec
DELETE FROM message_groups WHERE id = ANY(@ids::text[]) AND topic_id = @topic_id;
