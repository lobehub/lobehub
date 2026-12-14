import { type AnyColumn, isNull, ne, or, sql } from 'drizzle-orm';

import { agents, chatGroups, topics } from '../schemas';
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
 * history the Agent read) and are surfaced only through the Channel UI. Every
 * user-facing topic listing, search or aggregate must AND this in; the runtime
 * paths that execute inside the topic do not.
 */
export const notChannelTopic = () =>
  or(isNull(topics.trigger), ne(topics.trigger, CHANNEL_TOPIC_TRIGGER));

/**
 * Twin of {@link notChannelTopic} for tables that reference a topic by id
 * (messages). Rows without a topic are kept. Inner column names are fixed for
 * the same alias reason as {@link hasLiveParentTopic}.
 */
export const notChannelTopicRef = (topicIdColumn: AnyColumn) =>
  sql`NOT EXISTS (SELECT 1 FROM ${topics} WHERE ${sql.raw('"topics"."id"')} = ${topicIdColumn} AND ${sql.raw('"topics"."trigger"')} = ${CHANNEL_TOPIC_TRIGGER})`;

/**
 * A private agent or group of someone else that owns the topic. Inner column names are fixed for
 * the same alias reason as {@link hasLiveParentTopic}.
 */
const othersPrivateParent = (
  table: typeof agents | typeof chatGroups,
  name: 'agents' | 'chat_groups',
  parentColumn: 'agent_id' | 'group_id',
  scope: { userId: string; workspaceId: string },
) =>
  sql`EXISTS (SELECT 1 FROM ${table} WHERE ${sql.raw(`"${name}"."id" = "topics"."${parentColumn}"`)} AND ${sql.raw(`"${name}"."workspace_id"`)} = ${scope.workspaceId} AND ${sql.raw(`"${name}"."visibility"`)} = 'private' AND ${sql.raw(`"${name}"."user_id"`)} <> ${scope.userId})`;

/**
 * Someone else's private group that the topic's agent belongs to as a virtual (group-owned)
 * member. The guard reads it through `getWorkspaceAgentParentGroupIds`, so a topic with no
 * `group_id` still follows the group its agent was generated for, even when that agent itself
 * stayed public after the group was made private. The inner tables are aliased so the outer
 * query's own `agents` / `chat_groups` joins cannot capture their columns.
 */
const othersPrivateVirtualParentGroup = (scope: { userId: string; workspaceId: string }) =>
  sql`EXISTS (SELECT 1 FROM ${sql.raw('"chat_groups_agents" "vpg_link" JOIN "agents" "vpg_agent" ON "vpg_agent"."id" = "vpg_link"."agent_id" JOIN "chat_groups" "vpg_group" ON "vpg_group"."id" = "vpg_link"."chat_group_id" WHERE "vpg_link"."agent_id" = "topics"."agent_id" AND "vpg_link"."workspace_id"')} = ${scope.workspaceId} AND ${sql.raw('"vpg_agent"."virtual" = true AND "vpg_agent"."is_deleted" IS NOT TRUE AND "vpg_group"."workspace_id"')} = ${scope.workspaceId} AND ${sql.raw(`"vpg_group"."visibility" = 'private' AND "vpg_group"."user_id"`)} <> ${scope.userId})`;

/**
 * Keep a workspace topic only when its agent and group let the caller view it. A topic whose own
 * visibility is unset follows them (see `TopicVisibility`), so another member's private agent or
 * group hides it; a topic with its own visibility is decided by that alone, which
 * `buildWorkspaceWhere(scope, topics)` already applies. This is the visibility half of the
 * server's topic view guard (`assertCanViewTopicTargets`): a listing that ANDs it drops a hidden
 * topic instead of handing it to the guard, which refuses the whole list for one row. Like the
 * guard, the group side covers both the topic's own group and the group its agent is a virtual
 * member of. The guard's role checks stay with the guard. Personal scope has no visibility, so it
 * returns `undefined` there.
 */
export const topicParentsVisibleTo = (scope: { userId: string; workspaceId?: string | null }) => {
  const workspaceId = normalizeWorkspaceId(scope.workspaceId);
  if (!workspaceId) return undefined;
  const viewer = { userId: scope.userId, workspaceId };
  return sql`(${sql.raw('"topics"."visibility"')} IS NOT NULL OR (NOT ${othersPrivateParent(agents, 'agents', 'agent_id', viewer)} AND NOT ${othersPrivateParent(chatGroups, 'chat_groups', 'group_id', viewer)} AND NOT ${othersPrivateVirtualParentGroup(viewer)}))`;
};
