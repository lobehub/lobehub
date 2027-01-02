-- What a turn may still read of its context. The rules are those of
-- `revokedContextSources` in LobeHub Server, and apps/server/src/services/contextReplay/bothEngines
-- has the cases that both have to answer alike.
--
-- Every kind of source has a statement of its own, so only the kinds of those that fail are asked
-- again.
--
-- A row is in reach when it is one's own in the personal space, or in the workspace of the turn
-- and not private to somebody else. The visitor of a shared agent reads as its creator, but sees
-- only the files and documents that were made for this visitor of this share, and nobody else sees
-- those. A document belongs to one topic as well.

-- name: ReadLostBindings :many
-- Which of these references the agent has no readable binding for: ids of bindings, and ids of
-- documents. A deleted binding counts as long as it is readable, unless only live ones do. A
-- scalar subquery and not NOT EXISTS, which would read every document of the agent.
SELECT ref::text AS ref FROM unnest(@bindings::text[]) AS ref
WHERE (
  SELECT b.id FROM agent_documents b
  WHERE b.id = ref::uuid AND b.agent_id = @agent_id AND b.access_self & 2 <> 0
    AND (NOT @live::boolean OR b.deleted_at IS NULL)
    AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
      THEN b.workspace_id IS NULL AND b.user_id = @user_id
      ELSE b.workspace_id = sqlc.narg(workspace_id) END
    AND EXISTS (SELECT 1 FROM documents d WHERE d.id = b.document_id AND CASE WHEN sqlc.narg(share_id)::text IS NULL THEN NOT coalesce(d.metadata ? 'agentShare', false)
      ELSE d.metadata -> 'agentShare' ->> 'shareId' = sqlc.narg(share_id) AND d.metadata -> 'agentShare' ->> 'visitorUserId' = @visitor_id::text
        AND d.metadata -> 'agentShare' ->> 'topicId' = @topic_id::text END)
  LIMIT 1
) IS NULL
UNION ALL
SELECT ref::text FROM unnest(@documents::text[]) AS ref
WHERE (
  SELECT b.id FROM agent_documents b
  WHERE b.document_id = ref AND b.agent_id = @agent_id AND b.access_self & 2 <> 0
    AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
      THEN b.workspace_id IS NULL AND b.user_id = @user_id
      ELSE b.workspace_id = sqlc.narg(workspace_id) END
    AND EXISTS (SELECT 1 FROM documents d WHERE d.id = b.document_id AND CASE WHEN sqlc.narg(share_id)::text IS NULL THEN NOT coalesce(d.metadata ? 'agentShare', false)
      ELSE d.metadata -> 'agentShare' ->> 'shareId' = sqlc.narg(share_id) AND d.metadata -> 'agentShare' ->> 'visitorUserId' = @visitor_id::text
        AND d.metadata -> 'agentShare' ->> 'topicId' = @topic_id::text END)
  LIMIT 1
) IS NULL;

-- name: ReadDocumentReads :many
-- What decides about the documents that tools have shown. Reads is what the live binding says
-- that changed last, or nothing without one.
SELECT ref::text AS ref, coalesce(b.bound, false)::boolean AS bound, coalesce(b.reads, false)::boolean AS reads,
  (d.id IS NOT NULL)::boolean AS exists, (d.is_deleted IS NOT TRUE)::boolean AS live,
  coalesce(d.user_id = @user_id, false)::boolean AS mine, coalesce(d.workspace_id, '')::text AS workspace,
  coalesce(d.visibility = 'private', false)::boolean AS private,
  coalesce((SELECT p.access_level FROM resource_permissions p
    WHERE p.workspace_id = sqlc.narg(workspace_id)::text AND p.resource_type = 'document' AND p.resource_id = ref AND p.user_id IS NULL LIMIT 1), '')::text AS level,
  coalesce((SELECT p.access_level FROM resource_permissions p
    WHERE p.workspace_id = sqlc.narg(workspace_id)::text AND p.resource_type = 'document' AND p.resource_id = ref AND p.user_id = @user_id LIMIT 1), '')::text AS granted
FROM unnest(@ids::text[]) AS ref
LEFT JOIN documents d ON d.id = ref
LEFT JOIN LATERAL (
  SELECT true AS bound,
    (array_agg(b.access_self & 2 <> 0 ORDER BY b.updated_at DESC) FILTER (WHERE b.deleted_at IS NULL))[1] AS reads
  FROM agent_documents b
  WHERE b.document_id = ref AND b.agent_id = @agent_id
    AND CASE WHEN sqlc.narg(share_id)::text IS NULL THEN NOT coalesce(d.metadata ? 'agentShare', false)
      ELSE d.metadata -> 'agentShare' ->> 'shareId' = sqlc.narg(share_id) AND d.metadata -> 'agentShare' ->> 'visitorUserId' = @visitor_id::text
        AND d.metadata -> 'agentShare' ->> 'topicId' = @topic_id::text END
    AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
      THEN b.workspace_id IS NULL AND b.user_id = @user_id
      ELSE b.workspace_id = sqlc.narg(workspace_id) END
  HAVING count(*) > 0
) b ON true;

-- name: ReadReadableFiles :many
-- A conversation in a workspace may also have files from the personal space of its user, unless a
-- visitor reads them.
SELECT f.id FROM files f
WHERE f.id = ANY(@ids::text[]) AND f.is_deleted IS NOT TRUE
  AND CASE WHEN sqlc.narg(share_id)::text IS NULL THEN NOT coalesce(f.metadata ? 'agentShare', false)
    ELSE f.metadata -> 'agentShare' ->> 'shareId' = sqlc.narg(share_id) AND f.metadata -> 'agentShare' ->> 'visitorUserId' = @visitor_id::text END
  AND (f.user_id = @user_id AND f.workspace_id IS NULL AND (sqlc.narg(workspace_id)::text IS NULL OR sqlc.narg(share_id)::text IS NULL)
    OR f.workspace_id = sqlc.narg(workspace_id)::text
      AND (f.visibility = 'public' OR f.visibility IN ('private', 'owner') AND f.user_id = @user_id));

-- name: ReadReadableProjects :many
SELECT p.id FROM projects p
WHERE p.id = ANY(@ids::text[]) AND p.is_deleted IS NOT TRUE
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN p.workspace_id IS NULL AND p.user_id = @user_id
    ELSE p.workspace_id = sqlc.narg(workspace_id)
      AND (p.visibility = 'public' OR p.visibility IN ('private', 'owner') AND p.user_id = @user_id) END;

-- name: ReadReadableTasks :many
SELECT t.id FROM tasks t
WHERE t.id = ANY(@ids::text[]) AND t.is_deleted IS NOT TRUE
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN t.workspace_id IS NULL AND t.created_by_user_id = @user_id
    ELSE t.workspace_id = sqlc.narg(workspace_id)
      AND (t.visibility = 'public' OR t.visibility IN ('private', 'owner') AND t.created_by_user_id = @user_id) END;

-- name: ReadReadableGoals :many
-- A goal of a project needs the project as well.
SELECT g.id FROM goals g LEFT JOIN projects p ON p.id = g.project_id AND p.is_deleted IS NOT TRUE
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN p.workspace_id IS NULL AND p.user_id = @user_id
    ELSE p.workspace_id = sqlc.narg(workspace_id)
      AND (p.visibility = 'public' OR p.visibility IN ('private', 'owner') AND p.user_id = @user_id) END
WHERE g.id = ANY(@ids::text[]) AND g.is_deleted IS NOT TRUE
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN g.workspace_id IS NULL AND g.user_id = @user_id
    ELSE g.workspace_id = sqlc.narg(workspace_id)
      AND (g.visibility = 'public' OR g.visibility IN ('private', 'owner') AND g.user_id = @user_id) END
  AND (coalesce(g.project_id, '') = '' OR p.id IS NOT NULL);

-- name: ReadLibraries :many
-- What decides about libraries that are not in the trash.
SELECT k.id, (k.user_id = @user_id)::boolean AS mine, coalesce(k.workspace_id, '')::text AS workspace, (k.visibility = 'private')::boolean AS private,
  coalesce((SELECT p.access_level FROM resource_permissions p
    WHERE p.workspace_id = sqlc.narg(workspace_id)::text AND p.resource_type = 'knowledgeBase' AND p.resource_id = k.id AND p.user_id IS NULL LIMIT 1), '')::text AS level,
  coalesce((SELECT p.access_level FROM resource_permissions p
    WHERE p.workspace_id = sqlc.narg(workspace_id)::text AND p.resource_type = 'knowledgeBase' AND p.resource_id = k.id AND p.user_id = @user_id LIMIT 1), '')::text AS granted
FROM knowledge_bases k WHERE k.id = ANY(@ids::text[]) AND k.is_deleted IS NOT TRUE;

-- name: ReadTopics :many
-- The topics in reach, each with the agents and groups that decide about it. One without any of
-- those has one row. A topic from before it named its agent follows all agents of its session.
WITH topic AS (
  SELECT t.id, t.agent_id, t.group_id, t.session_id,
    (sqlc.narg(workspace_id)::text IS NULL OR coalesce(t.visibility, '') IN ('public', 'private'))::boolean AS decided
  FROM topics t
  WHERE t.id = ANY(@ids::text[]) AND t.is_deleted IS NOT TRUE AND t.sender_id IS NULL
    AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
      THEN t.workspace_id IS NULL AND t.user_id = @user_id::text
      ELSE t.workspace_id = sqlc.narg(workspace_id)
        AND (t.visibility IS NULL OR t.visibility = 'public' OR t.visibility IN ('private', 'owner') AND t.user_id = @user_id::text) END
), named AS (
  SELECT topic.id AS topic, topic.agent_id AS id FROM topic WHERE NOT decided AND topic.agent_id IS NOT NULL
  UNION SELECT topic.id, s.agent_id FROM topic JOIN agents_to_sessions s ON s.session_id = topic.session_id
    WHERE NOT decided AND topic.agent_id IS NULL AND topic.group_id IS NULL
), used AS (
  SELECT named.topic, 'agent' AS type, named.id FROM named
  UNION SELECT topic.id, 'agentGroup', topic.group_id FROM topic WHERE NOT decided AND topic.group_id IS NOT NULL
  UNION SELECT named.topic, 'agentGroup', g.chat_group_id FROM named
    JOIN chat_groups_agents g ON g.agent_id = named.id AND g.workspace_id = sqlc.narg(workspace_id)
    JOIN agents a ON a.id = g.agent_id AND a.virtual AND a.is_deleted IS NOT TRUE
), resource AS (
  SELECT used.topic, used.type, used.id, coalesce(a.user_id, c.user_id) = @user_id::text AS mine, coalesce(a.visibility, c.visibility) = 'private' AS private
  FROM used
  LEFT JOIN agents a ON used.type = 'agent' AND a.id = used.id AND a.is_deleted IS NOT TRUE
  LEFT JOIN chat_groups c ON used.type = 'agentGroup' AND c.id = used.id AND c.is_deleted IS NOT TRUE
  WHERE coalesce(a.workspace_id, c.workspace_id) = sqlc.narg(workspace_id)
)
SELECT topic.id, (r.id IS NOT NULL)::boolean AS follows,
  coalesce(r.mine, false)::boolean AS mine, coalesce(r.private, false)::boolean AS private,
  coalesce((SELECT p.access_level FROM resource_permissions p
    WHERE p.workspace_id = sqlc.narg(workspace_id) AND p.resource_type = r.type AND p.resource_id = r.id AND p.user_id IS NULL LIMIT 1), '')::text AS level,
  coalesce((SELECT p.access_level FROM resource_permissions p
    WHERE p.workspace_id = sqlc.narg(workspace_id) AND p.resource_type = r.type AND p.resource_id = r.id AND p.user_id = @user_id::text LIMIT 1), '')::text AS granted
FROM topic LEFT JOIN resource r ON r.topic = topic.id;

-- name: ReadTopicsOfVisitor :many
-- A visitor reads the own topics with the shared agent. Access to that is not looked at.
SELECT t.id FROM topics t
WHERE t.id = ANY(@ids::text[]) AND t.is_deleted IS NOT TRUE AND t.sender_id = @visitor_id::text AND t.agent_id = @agent_id::text
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN t.workspace_id IS NULL AND t.user_id = @user_id
    ELSE t.workspace_id = sqlc.narg(workspace_id)
      AND (t.visibility IS NULL OR t.visibility = 'public' OR t.visibility IN ('private', 'owner') AND t.user_id = @user_id) END;

-- name: ReadMember :one
-- What a member of the workspace is and may do, from the role and from grants of the whole
-- deployment. An owner who is not the primary one counts as an admin.
SELECT (CASE WHEN m.role = 'owner' AND w.primary_owner_id <> m.user_id THEN 'admin' ELSE m.role END)::text AS role,
  ARRAY(
    SELECT p.code FROM rbac_user_roles u
    JOIN rbac_roles r ON r.id = u.role_id AND r.is_active
    JOIN rbac_role_permissions rp ON rp.role_id = r.id
    JOIN rbac_permissions p ON p.id = rp.permission_id AND p.is_active
    WHERE u.user_id = m.user_id AND u.workspace_id IS NULL AND (u.expires_at IS NULL OR u.expires_at > now())
      AND p.code IN ('agent:read:all', 'agent:read:owner', 'agent:update:all', 'ai_model:invoke:all', 'ai_model:invoke:owner',
        'document:read:all', 'document:read:owner', 'document:update:all', 'knowledge_base:update:all')
  )::text[] AS codes
FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
WHERE m.workspace_id = @workspace_id AND m.user_id = @user_id AND m.deleted_at IS NULL;

-- name: ReadHeldDocuments :many
-- The bindings of the agent that these ids name: a binding, its document, or the file behind it.
-- Deleted and unreadable ones count, folders do not.
SELECT b.id::text AS ref, b.id FROM agent_documents b JOIN documents d ON d.id = b.document_id
WHERE b.id = ANY(ARRAY(SELECT ref::uuid FROM unnest(@bindings::text[]) AS ref)) AND b.agent_id = @agent_id
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN b.workspace_id IS NULL AND b.user_id = @user_id ELSE b.workspace_id = sqlc.narg(workspace_id) END
  AND d.file_type <> 'custom/folder'
  AND CASE WHEN sqlc.narg(share_id)::text IS NULL THEN NOT coalesce(d.metadata ? 'agentShare', false)
    ELSE d.metadata -> 'agentShare' ->> 'shareId' = sqlc.narg(share_id) AND d.metadata -> 'agentShare' ->> 'visitorUserId' = @visitor_id::text
      AND d.metadata -> 'agentShare' ->> 'topicId' = @topic_id::text END
UNION ALL
SELECT b.document_id, b.id FROM agent_documents b JOIN documents d ON d.id = b.document_id
WHERE b.document_id = ANY(@documents::text[]) AND b.agent_id = @agent_id
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN b.workspace_id IS NULL AND b.user_id = @user_id ELSE b.workspace_id = sqlc.narg(workspace_id) END
  AND d.file_type <> 'custom/folder'
  AND CASE WHEN sqlc.narg(share_id)::text IS NULL THEN NOT coalesce(d.metadata ? 'agentShare', false)
    ELSE d.metadata -> 'agentShare' ->> 'shareId' = sqlc.narg(share_id) AND d.metadata -> 'agentShare' ->> 'visitorUserId' = @visitor_id::text
      AND d.metadata -> 'agentShare' ->> 'topicId' = @topic_id::text END
UNION ALL
SELECT d.file_id, b.id FROM agent_documents b JOIN documents d ON d.id = b.document_id
WHERE d.file_id = ANY(@files::text[]) AND b.agent_id = @agent_id
  AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
    THEN b.workspace_id IS NULL AND b.user_id = @user_id ELSE b.workspace_id = sqlc.narg(workspace_id) END
  AND d.file_type <> 'custom/folder'
  AND CASE WHEN sqlc.narg(share_id)::text IS NULL THEN NOT coalesce(d.metadata ? 'agentShare', false)
    ELSE d.metadata -> 'agentShare' ->> 'shareId' = sqlc.narg(share_id) AND d.metadata -> 'agentShare' ->> 'visitorUserId' = @visitor_id::text
      AND d.metadata -> 'agentShare' ->> 'topicId' = @topic_id::text END;

-- name: ReadExistingLibraries :many
-- A library in the trash still exists.
SELECT id FROM knowledge_bases WHERE id = ANY(@ids::text[]);

-- name: ReadReadablePersonas :many
-- A persona keeps its id when its text changes. Snapshots from before it was named by that have the
-- SHA-256 of its text, which cannot be looked up: these may be read as long as the user has one.
SELECT p.id::text AS ref FROM user_memory_persona_documents p
WHERE p.id = ANY(@ids::text[]) AND p.id <> '' AND p.user_id = @user_id
UNION ALL
SELECT h.hash::text AS ref FROM unnest(@hashes::text[]) AS h (hash)
WHERE EXISTS (SELECT FROM user_memory_persona_documents p WHERE p.user_id = @user_id AND p.profile = 'default');

-- name: ReadReadableMemories :many
-- A memory belongs to a user and to no workspace. What it was taken from, its parent, must not be in
-- the trash or turned down. Contexts can have a list of parents from before they had one: any will do.
SELECT ('activities:' || m.id)::text AS ref FROM user_memories_activities m
WHERE m.id = ANY(@activities::text[]) AND m.user_id = @user_id
  AND (m.user_memory_id IS NULL OR EXISTS (
    SELECT FROM user_memories p WHERE p.id = m.user_memory_id AND p.user_id = @user_id AND p.is_deleted IS NOT TRUE
      AND (p.state IS NULL OR p.state NOT IN ('superseded', 'rejected'))))
UNION ALL
SELECT ('identities:' || m.id)::text AS ref FROM user_memories_identities m
WHERE m.id = ANY(@identities::text[]) AND m.user_id = @user_id
  AND (m.user_memory_id IS NULL OR EXISTS (
    SELECT FROM user_memories p WHERE p.id = m.user_memory_id AND p.user_id = @user_id AND p.is_deleted IS NOT TRUE
      AND (p.state IS NULL OR p.state NOT IN ('superseded', 'rejected'))))
UNION ALL
SELECT ('preferences:' || m.id)::text AS ref FROM user_memories_preferences m
WHERE m.id = ANY(@preferences::text[]) AND m.user_id = @user_id
  AND (m.user_memory_id IS NULL OR EXISTS (
    SELECT FROM user_memories p WHERE p.id = m.user_memory_id AND p.user_id = @user_id AND p.is_deleted IS NOT TRUE
      AND (p.state IS NULL OR p.state NOT IN ('superseded', 'rejected'))))
UNION ALL
SELECT ('contexts:' || m.id)::text FROM user_memories_contexts m
WHERE m.id = ANY(@contexts::text[]) AND m.user_id = @user_id
  AND CASE WHEN m.user_memory_id IS NOT NULL THEN EXISTS (
    SELECT FROM user_memories p WHERE p.id = m.user_memory_id AND p.user_id = @user_id AND p.is_deleted IS NOT TRUE
      AND (p.state IS NULL OR p.state NOT IN ('superseded', 'rejected')))
  ELSE m.user_memory_ids IS NULL OR jsonb_array_length(m.user_memory_ids) = 0 OR m.user_memory_ids ?| ARRAY(
    SELECT p.id::text FROM user_memories p WHERE p.user_id = @user_id AND p.is_deleted IS NOT TRUE
      AND (p.state IS NULL OR p.state NOT IN ('superseded', 'rejected'))) END;

-- The rest is about snapshots from when every document of the agent was a source, and follows
-- `narrowLegacyDocumentSources`.

-- name: ReadTopicsOfAnswers :many
SELECT id, topic_id FROM messages WHERE id = ANY(@ids::text[]);

-- name: ReadConversation :one
-- When a conversation started, and who answered in it. Its first messages may have been deleted
-- since, and the topic can be younger than they are. LobeHub Server counts in milliseconds.
SELECT date_trunc('milliseconds', least(
    (SELECT min(t.created_at) FROM topics t WHERE t.id = ANY(@topics::text[])), min(m.created_at)))::timestamptz AS started_at,
  coalesce(array_agg(DISTINCT m.agent_id) FILTER (WHERE m.agent_id IS NOT NULL), '{}')::text[] AS agents
FROM messages m WHERE m.topic_id = ANY(@topics::text[]);

-- name: ReadNamedDocuments :many
-- Everything in a conversation that looks like the id of a document, a file or a binding. What a
-- user writes can have it with the escapes of markdown. The open document of a topic goes into the
-- prompt without any message naming it.
SELECT CASE WHEN strpos(found.id, '_') > 0 THEN found.id ELSE lower(found.id) END::text AS id FROM (
  SELECT DISTINCT (regexp_matches(
    concat_ws(' ', replace(m.content, '\_', '_'), p.arguments, p.state::text),
    '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}|(?:docs|file)_[0-9A-Za-z_]+', 'g'))[1] AS id
  FROM messages m LEFT JOIN message_plugins p ON p.id = m.id
  WHERE m.topic_id = ANY(@topics::text[])
) AS found
UNION SELECT document_id::text FROM topic_documents WHERE topic_id = ANY(@topics::text[]);

-- name: ReadUnseenBindings :many
-- Which of these bindings no prompt can have shown but as a row of a list: progressive since they
-- were created or since before the conversation, readable now, and not of a document that was shown.
SELECT ref::text AS ref FROM unnest(@bindings::text[]) AS ref
WHERE EXISTS (
  SELECT FROM agent_documents b
  WHERE b.id = ref::uuid AND b.agent_id = ANY(@agents::text[]) AND b.policy_load = 'progressive' AND b.access_self & 2 <> 0
    AND (b.updated_at < @since::timestamptz OR b.updated_at = b.created_at)
    AND CASE WHEN sqlc.narg(workspace_id)::text IS NULL
      THEN b.workspace_id IS NULL AND b.user_id = @user_id
      ELSE b.workspace_id = sqlc.narg(workspace_id) END
    AND EXISTS (SELECT 1 FROM documents d WHERE d.id = b.document_id AND NOT coalesce(d.metadata ? 'agentShare', false))
    AND b.document_id <> ALL(@shown::text[])
    AND b.document_id NOT IN (SELECT d.id FROM documents d WHERE d.file_id = ANY(@files::text[]))
);
