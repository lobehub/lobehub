import { and, type AnyColumn, eq, isNull, ne, or, sql } from 'drizzle-orm';

import { agents, channelJobs, channelMembers, channels, topics } from '../schemas';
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
 * shares its Channel, so any of them places it.
 */
export const readableChannelTopic = (viewer: { userId: string; workspaceId?: string | null }) => {
  const workspaceId = normalizeWorkspaceId(viewer.workspaceId);

  return and(
    eq(topics.trigger, CHANNEL_TOPIC_TRIGGER),
    notTrashed(topics.isDeleted),
    or(
      eq(topics.userId, viewer.userId),
      sql`EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${topics.agentId} AND ${agents.userId} = ${viewer.userId})`,
    ),
    sql`EXISTS (
      SELECT 1 FROM ${channelJobs}
      INNER JOIN ${channels} ON ${channels.id} = ${channelJobs.channelId}
      WHERE ${channelJobs.topicId} = ${topics.id}
        AND ${notTrashed(channels.isDeleted)}
        AND ${workspaceId ? eq(channels.workspaceId, workspaceId) : isNull(channels.workspaceId)}
        AND (${isNull(topics.senderId)} OR EXISTS (
          SELECT 1 FROM ${channelMembers}
          WHERE ${channelMembers.channelId} = ${channels.id}
            AND ${channelMembers.userId} = ${viewer.userId}
            AND ${channelMembers.actorType} = 'user'
            AND ${channelMembers.status} = 'active'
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

interface Viewer {
  userId: string;
  workspaceId: string;
}

/**
 * The column an agent check reads the agent id from. It is an identifier spliced into `sql.raw`,
 * not a value that could be bound, so only these fixed references are accepted.
 */
type AgentIdColumn = '"agents"."id"' | '"ses_link"."agent_id"' | '"topics"."agent_id"';

/**
 * Someone else's private agent `agentId` in this workspace. Unlike
 * the guard, which skips a trashed parent, a trashed private parent still hides its topics:
 * hiding more never fails the list, and trashing must not expose a private conversation. The
 * inner tables of these helpers are aliased so the outer query's own `agents` / `chat_groups`
 * joins cannot capture their columns, for the same reason as {@link hasLiveParentTopic}.
 */
const othersPrivateAgent = (agentId: AgentIdColumn, viewer: Viewer) =>
  sql`EXISTS (SELECT 1 FROM ${sql.raw(`"agents" "pa_agent" WHERE "pa_agent"."id" = ${agentId} AND "pa_agent"."workspace_id"`)} = ${viewer.workspaceId} AND ${sql.raw(`"pa_agent"."visibility" = 'private' AND "pa_agent"."user_id"`)} <> ${viewer.userId})`;

/** Someone else's private group that owns the topic directly. */
const othersPrivateGroup = (viewer: Viewer) =>
  sql`EXISTS (SELECT 1 FROM ${sql.raw(`"chat_groups" "pg_group" WHERE "pg_group"."id" = "topics"."group_id" AND "pg_group"."workspace_id"`)} = ${viewer.workspaceId} AND ${sql.raw(`"pg_group"."visibility" = 'private' AND "pg_group"."user_id"`)} <> ${viewer.userId})`;

/**
 * Someone else's private group that `agentId` belongs to as a live virtual (group-owned) member,
 * as `getWorkspaceAgentParentGroupIds` reads it for the guard. A group made private keeps its
 * virtual members public and their topics carry no `group_id`, yet the guard still follows them.
 */
const othersPrivateVirtualParentGroup = (agentId: AgentIdColumn, viewer: Viewer) =>
  sql`EXISTS (SELECT 1 FROM ${sql.raw(`"chat_groups_agents" "vpg_link" JOIN "agents" "vpg_agent" ON "vpg_agent"."id" = "vpg_link"."agent_id" JOIN "chat_groups" "vpg_group" ON "vpg_group"."id" = "vpg_link"."chat_group_id" WHERE "vpg_link"."agent_id" = ${agentId} AND "vpg_link"."workspace_id"`)} = ${viewer.workspaceId} AND ${sql.raw('"vpg_agent"."virtual" = true AND "vpg_agent"."is_deleted" IS NOT TRUE AND "vpg_group"."workspace_id"')} = ${viewer.workspaceId} AND ${sql.raw(`"vpg_group"."visibility" = 'private' AND "vpg_group"."user_id"`)} <> ${viewer.userId})`;

/** An agent the guard checks for the topic that the viewer cannot see: itself or its group. */
const hidesTopic = (agentId: AgentIdColumn, viewer: Viewer) =>
  sql`(${othersPrivateAgent(agentId, viewer)} OR ${othersPrivateVirtualParentGroup(agentId, viewer)})`;

/**
 * Keep a workspace agent row (an unaliased `agents` in the outer query) unless it is a live
 * virtual member of another member's private group: the parent-group cap the resource guard
 * applies to a direct agent id. The agent's own visibility stays with
 * `buildWorkspaceWhere(scope, agents)`. Personal scope has no visibility, so it returns `undefined`.
 */
export const agentParentsVisibleTo = (scope: { userId: string; workspaceId?: string | null }) => {
  const workspaceId = normalizeWorkspaceId(scope.workspaceId);
  if (!workspaceId) return undefined;
  return sql`NOT ${othersPrivateVirtualParentGroup('"agents"."id"', { userId: scope.userId, workspaceId })}`;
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
 */
export const topicParentsVisibleTo = (scope: { userId: string; workspaceId?: string | null }) => {
  const workspaceId = normalizeWorkspaceId(scope.workspaceId);
  if (!workspaceId) return undefined;
  const viewer = { userId: scope.userId, workspaceId };
  const sessionAgentHides = sql`EXISTS (SELECT 1 FROM ${sql.raw('"agents_to_sessions" "ses_link" WHERE "topics"."agent_id" IS NULL AND "topics"."group_id" IS NULL AND "ses_link"."session_id" = "topics"."session_id"')} AND ${hidesTopic('"ses_link"."agent_id"', viewer)})`;
  return sql`(${sql.raw('"topics"."visibility"')} IS NOT NULL OR (NOT ${othersPrivateGroup(viewer)} AND NOT ${hidesTopic('"topics"."agent_id"', viewer)} AND NOT ${sessionAgentHides}))`;
};
