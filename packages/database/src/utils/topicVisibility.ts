import { and, type AnyColumn, eq, isNull, ne, or, sql } from 'drizzle-orm';

import { agents, channelJobs, channelMembers, channels, topics } from '../schemas';
import { notShareVisitorTopic, notShareVisitorTopicRef } from './shareVisitor';
import { notTrashed } from './softDelete';
import { normalizeWorkspaceId } from './workspace';

/**
 * Keep a row when it has no topic parent, or when that parent is still live.
 *
 * Topic soft deletion deliberately leaves child messages unstamped, so direct
 * message-table reads must carry this fence in addition to their own recycle-
 * bin predicate. The inner column names are fixed for the same reason as
 * `notShareVisitorTopicRef`: relational-query aliases must not rewrite the
 * correlated topic columns to the outer table alias.
 */
export const hasLiveParentTopic = (topicIdColumn: AnyColumn) =>
  sql`(${topicIdColumn} IS NULL OR EXISTS (SELECT 1 FROM ${topics} WHERE ${sql.raw('"topics"."id"')} = ${topicIdColumn} AND ${sql.raw('"topics"."is_deleted"')} IS NOT TRUE))`;

/** `topics.trigger` of an Agent's private execution context for a Channel request. */
export const CHANNEL_TOPIC_TRIGGER = 'channel';

/**
 * Channel run topics carry other members' Channel content (the request and any
 * history the Agent read). Every user-facing topic listing, search or aggregate
 * must AND this in, unless it admits them through {@link readableChannelTopic};
 * the runtime paths that execute inside the topic do not.
 */
export const notChannelTopic = () =>
  or(isNull(topics.trigger), ne(topics.trigger, CHANNEL_TOPIC_TRIGGER));

/**
 * The Channel run topics the viewer may read, for a list that opts in to them. It stands in for
 * the list's own ownership and share-visitor conditions, because a run executes as its requester
 * (or, for a guest of a shared Agent, as the Agent's owner):
 *
 * - the viewer's own run, or a run of an Agent they own, that executed as its requester
 *   (`senderId` empty): always, whether or not they are in the Channel;
 * - a guest's run (`senderId` set) under the viewer's account or Agent: only while the viewer is
 *   an active member of the Channel, where the request and reply are already visible to them.
 *
 * Only live Channels of the viewer's workspace (or personal space) count. Every job of a topic
 * shares its Channel, so any of them places it. Inner tables are aliased so outer queries joining
 * `agents` (such as FTS hydration) never collide with the correlated subqueries.
 */
export const readableChannelTopic = (viewer: { userId: string; workspaceId?: string | null }) => {
  const workspaceId = normalizeWorkspaceId(viewer.workspaceId);

  return and(
    eq(topics.trigger, CHANNEL_TOPIC_TRIGGER),
    notTrashed(topics.isDeleted),
    or(
      eq(topics.userId, viewer.userId),
      sql`EXISTS (SELECT 1 FROM ${agents} "rct_agent" WHERE "rct_agent"."id" = ${topics.agentId} AND "rct_agent"."user_id" = ${viewer.userId})`,
    ),
    sql`EXISTS (
      SELECT 1 FROM ${channelJobs} "rct_job"
      INNER JOIN ${channels} "rct_channel" ON "rct_channel"."id" = "rct_job"."channel_id"
      WHERE "rct_job"."topic_id" = ${topics.id}
        AND "rct_channel"."is_deleted" IS NOT TRUE
        AND ${workspaceId ? sql`"rct_channel"."workspace_id" = ${workspaceId}` : sql`"rct_channel"."workspace_id" IS NULL`}
        AND (${isNull(topics.senderId)} OR EXISTS (
          SELECT 1 FROM ${channelMembers} "rct_member"
          WHERE "rct_member"."channel_id" = "rct_channel"."id"
            AND "rct_member"."user_id" = ${viewer.userId}
            AND "rct_member"."actor_type" = 'user'
            AND "rct_member"."status" = 'active'
        ))
    )`,
  );
};

/**
 * Twin of {@link notChannelTopic} for tables that reference a topic by id
 * (messages). Rows without a topic are kept. Inner column names are fixed for
 * the same alias reason as {@link hasLiveParentTopic}.
 */
export const notChannelTopicRef = (topicIdColumn: AnyColumn) =>
  sql`NOT EXISTS (SELECT 1 FROM ${topics} WHERE ${sql.raw('"topics"."id"')} = ${topicIdColumn} AND ${sql.raw('"topics"."trigger"')} = ${CHANNEL_TOPIC_TRIGGER})`;

/**
 * Join-free check that a referenced topic is a Channel run topic. Used to keep
 * ParadeDB personal-mode inner BM25 scans free of `join`, `workspace_id`, and
 * `agent_id` predicates while deferring full {@link readableChannelTopic}
 * enforcement to the outer query.
 */
export const isChannelTopicRef = (topicIdColumn: AnyColumn) =>
  sql`EXISTS (SELECT 1 FROM ${topics} WHERE ${sql.raw('"topics"."id"')} = ${topicIdColumn} AND ${sql.raw('"topics"."trigger"')} = ${CHANNEL_TOPIC_TRIGGER})`;

/**
 * Foreign-key twin of {@link readableChannelTopic} for queries whose outer row
 * is a subquery alias (`topic_hits`) or a referencing table (`messages`).
 * Inner tables are aliased so outer joins cannot capture correlated columns.
 */
export const readableChannelTopicRef = (
  topicIdColumn: AnyColumn,
  viewer: { userId: string; workspaceId?: string | null },
) => {
  const workspaceId = normalizeWorkspaceId(viewer.workspaceId);

  return sql`EXISTS (
    SELECT 1 FROM ${topics} "rct_topic"
    WHERE "rct_topic"."id" = ${topicIdColumn}
      AND "rct_topic"."trigger" = ${CHANNEL_TOPIC_TRIGGER}
      AND "rct_topic"."is_deleted" IS NOT TRUE
      AND (
        "rct_topic"."user_id" = ${viewer.userId}
        OR EXISTS (
          SELECT 1 FROM ${agents} "rct_agent"
          WHERE "rct_agent"."id" = "rct_topic"."agent_id"
            AND "rct_agent"."user_id" = ${viewer.userId}
        )
      )
      AND EXISTS (
        SELECT 1 FROM ${channelJobs} "rct_job"
        INNER JOIN ${channels} "rct_channel" ON "rct_channel"."id" = "rct_job"."channel_id"
        WHERE "rct_job"."topic_id" = "rct_topic"."id"
          AND "rct_channel"."is_deleted" IS NOT TRUE
          AND ${workspaceId ? sql`"rct_channel"."workspace_id" = ${workspaceId}` : sql`"rct_channel"."workspace_id" IS NULL`}
          AND (
            "rct_topic"."sender_id" IS NULL
            OR EXISTS (
              SELECT 1 FROM ${channelMembers} "rct_member"
              WHERE "rct_member"."channel_id" = "rct_channel"."id"
                AND "rct_member"."user_id" = ${viewer.userId}
                AND "rct_member"."actor_type" = 'user'
                AND "rct_member"."status" = 'active'
            )
          )
      )
  )`;
};

interface SearchableTopicScope {
  callerAgentVisibility?: 'private' | 'public' | null;
  userId: string;
  workspaceId?: string | null;
}

/**
 * Topic visibility predicate for user-facing search (`topics` table or joined
 * `topics` alias): admits non-visitor non-channel topics plus Channel runs the
 * viewer may read. Public caller agents fail closed and never see Channel run
 * topics, even when executing on behalf of a member who can read them.
 */
export const searchableTopicVisibility = (scope: SearchableTopicScope) => {
  const nonChannel = and(notShareVisitorTopic(), notChannelTopic());
  if (scope.callerAgentVisibility === 'public') return nonChannel;
  return or(nonChannel, readableChannelTopic(scope));
};

/**
 * Message-table twin of {@link searchableTopicVisibility} for scans without a
 * `topics` join. Topic-less messages satisfy the non-channel branch.
 */
export const searchableMessageTopicVisibility = (
  topicIdColumn: AnyColumn,
  scope: SearchableTopicScope,
) => {
  const nonChannel = and(notShareVisitorTopicRef(topicIdColumn), notChannelTopicRef(topicIdColumn));
  if (scope.callerAgentVisibility === 'public') return nonChannel;
  return or(nonChannel, readableChannelTopicRef(topicIdColumn, scope));
};

interface Viewer {
  userId: string;
  workspaceId: string;
}

/**
 * The ids of other members' private agents of this workspace. Unlike the guard, which skips a
 * trashed parent, a trashed private parent still hides its topics: hiding more never fails the
 * list, and trashing must not expose a private conversation. The inner tables of these helpers
 * are aliased so the outer query's own `agents` / `chat_groups` joins cannot capture their
 * columns, for the same reason as {@link hasLiveParentTopic}.
 */
const othersPrivateAgentIds = (viewer: Viewer) =>
  sql`SELECT "pa_agent"."id" FROM "agents" "pa_agent" WHERE "pa_agent"."workspace_id" = ${viewer.workspaceId} AND "pa_agent"."visibility" = 'private' AND "pa_agent"."user_id" <> ${viewer.userId}`;

/** The ids of other members' private groups of this workspace. */
const othersPrivateGroupIds = (viewer: Viewer) =>
  sql`SELECT "pg_group"."id" FROM "chat_groups" "pg_group" WHERE "pg_group"."workspace_id" = ${viewer.workspaceId} AND "pg_group"."visibility" = 'private' AND "pg_group"."user_id" <> ${viewer.userId}`;

/**
 * The live virtual (group-owned) members of other members' private groups, as
 * `getWorkspaceAgentParentGroupIds` reads them for the guard. A group made private keeps its
 * virtual members public and their topics carry no `group_id`, yet the guard still follows them.
 */
const othersPrivateGroupVirtualAgentIds = (viewer: Viewer) =>
  sql`SELECT "vpg_link"."agent_id" FROM "chat_groups_agents" "vpg_link" JOIN "agents" "vpg_agent" ON "vpg_agent"."id" = "vpg_link"."agent_id" JOIN "chat_groups" "vpg_group" ON "vpg_group"."id" = "vpg_link"."chat_group_id" WHERE "vpg_link"."workspace_id" = ${viewer.workspaceId} AND "vpg_agent"."virtual" = true AND "vpg_agent"."is_deleted" IS NOT TRUE AND "vpg_group"."workspace_id" = ${viewer.workspaceId} AND "vpg_group"."visibility" = 'private' AND "vpg_group"."user_id" <> ${viewer.userId}`;

/** The agents the guard refuses the viewer: private themselves, or through their group. */
const hiddenAgentIds = (viewer: Viewer) =>
  sql`${othersPrivateAgentIds(viewer)} UNION ALL ${othersPrivateGroupVirtualAgentIds(viewer)}`;

/**
 * Keep a workspace agent row (an unaliased `agents` in the outer query) unless it is a live
 * virtual member of another member's private group: the parent-group cap the resource guard
 * applies to a direct agent id. The agent's own visibility stays with
 * `buildWorkspaceWhere(scope, agents)`. Personal scope has no visibility, so it returns `undefined`.
 */
export const agentParentsVisibleTo = (scope: { userId: string; workspaceId?: string | null }) => {
  const workspaceId = normalizeWorkspaceId(scope.workspaceId);
  if (!workspaceId) return undefined;
  return sql`"agents"."id" NOT IN (${othersPrivateGroupVirtualAgentIds({ userId: scope.userId, workspaceId })})`;
};

/**
 * Keep a workspace topic only when its agent and group let the caller view it. A topic whose own
 * visibility is unset follows them (see `TopicVisibility`), so another member's private agent or
 * group hides it; a topic with its own visibility is decided by that alone, which
 * `buildWorkspaceWhere(scope, topics)` already applies. This is the visibility half of the
 * server's topic view guard (`assertCanViewTopicTargets`): a listing that ANDs it drops a hidden
 * topic instead of handing it to the guard, which refuses the whole list for one row. It checks
 * what the guard checks: the topic's group, and its agent together with the groups that agent is
 * a virtual member of. A legacy topic with neither agent nor group resolves its agents through
 * `agents_to_sessions`, as the guard does. The guard's role checks stay with the guard. Personal
 * scope has no visibility, so it returns `undefined` there.
 *
 * The hidden ids are sets that do not depend on the topic row, so Postgres reads each once and
 * probes it per topic. An `EXISTS` correlated to the row costs a list of a whole workspace about
 * a second at 30,000 topics.
 */
export const topicParentsVisibleTo = (scope: { userId: string; workspaceId?: string | null }) => {
  const workspaceId = normalizeWorkspaceId(scope.workspaceId);
  if (!workspaceId) return undefined;
  const viewer = { userId: scope.userId, workspaceId };
  const groupVisible = sql`("topics"."group_id" IS NULL OR "topics"."group_id" NOT IN (${othersPrivateGroupIds(viewer)}))`;
  const agentVisible = sql`("topics"."agent_id" IS NULL OR "topics"."agent_id" NOT IN (${hiddenAgentIds(viewer)}))`;
  const sessionAgentsVisible = sql`("topics"."agent_id" IS NOT NULL OR "topics"."group_id" IS NOT NULL OR "topics"."session_id" IS NULL OR "topics"."session_id" NOT IN (SELECT "ses_link"."session_id" FROM "agents_to_sessions" "ses_link" WHERE "ses_link"."agent_id" IN (${hiddenAgentIds(viewer)})))`;
  return sql`("topics"."visibility" IS NOT NULL OR (${groupVisible} AND ${agentVisible} AND ${sessionAgentsVisible}))`;
};
