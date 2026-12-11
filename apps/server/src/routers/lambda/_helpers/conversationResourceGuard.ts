import type { TopicVisibility } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { inArray } from 'drizzle-orm';

import { RbacModel } from '@/database/models/rbac';
import { agentsToSessions, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  assertCanPerformResourceAction,
  canPerformResourceAction,
  getResourceMeta,
} from '@/server/services/resourcePermission';
import { resolveWorkspaceGrantedPermissions } from '@/server/services/workspacePermission';

import { getWorkspaceAgentParentGroupIds } from './workspaceAgentGuard';

export interface ConversationGuardCtx {
  db: LobeChatDatabase;
  grantedPermissions?: readonly string[];
  userId: string;
  workspaceId?: string | null;
}

export interface ConversationTarget {
  agentId?: string | null;
  groupId?: string | null;
}

export interface CreateMessageTarget extends ConversationTarget {
  parentId?: string | null;
  topicId?: string | null;
}

export interface ResolvedConversationTarget {
  meta: NonNullable<Awaited<ReturnType<typeof getResourceMeta>>>;
  resourceId: string;
  resourceType: 'agent' | 'agentGroup';
}

/**
 * Workspace General-access guard for conversations.
 *
 * Workspace topics/messages are visible workspace-wide (`buildWorkspaceWhere`
 * matches every member's rows), so reads still need VIEW access to the owning
 * agent/group. Shared conversation writes require USE access; `view`-level
 * General access remains read-only.
 *
 * Personal mode (no workspaceId) is a no-op. Targets that don't resolve to a
 * workspace-shared agent/group of the CURRENT workspace (inbox, legacy rows,
 * cross-workspace ids) fall through — the models' workspace ownership WHERE
 * already keeps those writes scoped.
 */
const resolveConversationTargets = async (
  ctx: Pick<ConversationGuardCtx, 'db' | 'workspaceId'>,
  targets: ConversationTarget[],
): Promise<ResolvedConversationTarget[]> => {
  const workspaceId = ctx.workspaceId ?? undefined;
  if (!workspaceId || targets.length === 0) return [];

  // A conversation belongs to its group when it has one, otherwise its agent.
  const refs = new Map<string, { resourceId: string; resourceType: 'agent' | 'agentGroup' }>();
  for (const target of targets) {
    if (target.groupId) {
      refs.set(`agentGroup:${target.groupId}`, {
        resourceId: target.groupId,
        resourceType: 'agentGroup',
      });
    }
    if (target.agentId) {
      refs.set(`agent:${target.agentId}`, { resourceId: target.agentId, resourceType: 'agent' });
    }
  }

  // Agent-only context is client-supplied and may point directly at a virtual
  // group member. Its conversation capability cannot exceed any parent group,
  // matching the execution and configuration guards.
  const agentRefs = [...refs.values()].filter((ref) => ref.resourceType === 'agent');
  const parentGroupIds = await Promise.all(
    agentRefs.map((ref) =>
      getWorkspaceAgentParentGroupIds({ agentId: ref.resourceId, db: ctx.db, workspaceId }),
    ),
  );
  for (const groupId of parentGroupIds.flat()) {
    refs.set(`agentGroup:${groupId}`, { resourceId: groupId, resourceType: 'agentGroup' });
  }

  const resolved: ResolvedConversationTarget[] = [];
  for (const { resourceId, resourceType } of refs.values()) {
    const meta = await getResourceMeta(ctx.db, resourceType, resourceId);
    // Not a resource of the current workspace — nothing to guard at this
    // layer; the ownership WHERE keeps foreign ids unreachable anyway.
    if (!meta || meta.workspaceId !== workspaceId) continue;

    resolved.push({ meta, resourceId, resourceType });
  }

  return resolved;
};

const assertCanAccessConversationTargets = async (
  ctx: ConversationGuardCtx,
  targets: ConversationTarget[],
  action: 'use' | 'view',
): Promise<ResolvedConversationTarget[]> => {
  const workspaceId = ctx.workspaceId ?? undefined;
  if (!workspaceId) return [];

  const resolved = await resolveConversationTargets(ctx, targets);
  for (const { meta, resourceId, resourceType } of resolved) {
    await assertCanPerformResourceAction({
      action,
      db: ctx.db,
      grantedPermissions: ctx.grantedPermissions,
      meta,
      resourceId,
      resourceType,
      userId: ctx.userId,
      workspaceId,
    });
  }
  return resolved;
};

export const assertCanUseConversationTargets = async (
  ctx: ConversationGuardCtx,
  targets: ConversationTarget[],
): Promise<ResolvedConversationTarget[]> => assertCanAccessConversationTargets(ctx, targets, 'use');

/**
 * Assert read-only access to authoritative agent/group context and return the
 * resources that were actually checked. An empty workspace result is a
 * vacuous pass, not authorization; token/operation callers must fail closed or
 * fall back to an independently resolved topic resource.
 */
export const assertCanViewConversationTargets = async (
  ctx: ConversationGuardCtx,
  targets: ConversationTarget[],
): Promise<ResolvedConversationTarget[]> =>
  assertCanAccessConversationTargets(ctx, targets, 'view');

/**
 * Resolve message ids to their owning agent/group from the DB rows (client
 * context is untrusted) and assert `use` access. Rows without a direct
 * agentId/groupId fall back to their topic's linkage.
 */
export const assertCanUseMessageTargets = async (
  ctx: ConversationGuardCtx,
  messageIds: string[],
): Promise<void> => {
  if (!ctx.workspaceId || messageIds.length === 0) return;

  const rows = await ctx.db
    .select({ agentId: messages.agentId, groupId: messages.groupId, topicId: messages.topicId })
    .from(messages)
    .where(inArray(messages.id, messageIds));

  const targets: ConversationTarget[] = [];
  const fallbackTopicIds = new Set<string>();
  for (const row of rows) {
    if (row.agentId || row.groupId) targets.push(row);
    else if (row.topicId) fallbackTopicIds.add(row.topicId);
  }

  await assertCanUseConversationTargets(ctx, targets);
  if (fallbackTopicIds.size > 0) {
    await assertCanUseTopicTargets(ctx, [...fallbackTopicIds]);
  }
};

/**
 * Read-only counterpart used by source-locator Review. Message ids locate the
 * authoritative conversation resource but never grant access themselves.
 * Missing rows are intentionally not treated as authorization; the durable
 * business lookup must require an all-or-none source match and fail closed on
 * partial/mismatched batches.
 */
export const assertCanViewMessageTargets = async (
  ctx: ConversationGuardCtx,
  messageIds: string[],
): Promise<void> => {
  if (!ctx.workspaceId || messageIds.length === 0) return;

  const rows = await ctx.db
    .select({ agentId: messages.agentId, groupId: messages.groupId, topicId: messages.topicId })
    .from(messages)
    .where(inArray(messages.id, messageIds));

  const targets: ConversationTarget[] = [];
  const fallbackTopicIds = new Set<string>();
  for (const row of rows) {
    if (row.agentId || row.groupId) targets.push(row);
    else if (row.topicId) fallbackTopicIds.add(row.topicId);
  }

  await assertCanViewConversationTargets(ctx, targets);
  if (fallbackTopicIds.size > 0) {
    await assertCanViewTopicTargets(ctx, [...fallbackTopicIds]);
  }
};

/**
 * The `topics` columns every topic access decision reads. A caller that already
 * loaded the row — a by-id read — passes it to the guards instead of an id, so
 * the topic is never read twice.
 */
export interface TopicAccessRow {
  agentId: string | null;
  groupId: string | null;
  id: string;
  sessionId: string | null;
  userId: string;
  visibility: TopicVisibility | null;
  workspaceId: string | null;
}

/** A topic id for the guard to look up, or the row the caller already loaded. */
export type TopicAccessRef = string | TopicAccessRow;

const loadTopicAccessRows = async (
  db: LobeChatDatabase,
  refs: readonly TopicAccessRef[],
): Promise<TopicAccessRow[]> => {
  const loaded: TopicAccessRow[] = [];
  const ids: string[] = [];
  for (const ref of refs) {
    if (typeof ref === 'string') ids.push(ref);
    else loaded.push(ref);
  }
  if (ids.length === 0) return loaded;

  const rows = await db
    .select({
      agentId: topics.agentId,
      groupId: topics.groupId,
      id: topics.id,
      sessionId: topics.sessionId,
      userId: topics.userId,
      visibility: topics.visibility,
      workspaceId: topics.workspaceId,
    })
    .from(topics)
    .where(inArray(topics.id, ids));

  return [...loaded, ...rows];
};

/**
 * The topic's own visibility, when it is the one that decides: set, and on a
 * topic of the caller's workspace. `null` — every topic until something sets
 * it — means the topic follows its agent / group. Visibility is a workspace
 * concept, so personal and foreign rows never get here.
 */
const ownTopicVisibility = (
  row: Pick<TopicAccessRow, 'visibility' | 'workspaceId'>,
  workspaceId: string,
): TopicVisibility | null =>
  row.workspaceId === workspaceId && (row.visibility === 'private' || row.visibility === 'public')
    ? row.visibility
    : null;

/**
 * What a topic's own visibility says about one caller, before its agent /
 * group's access is consulted:
 *
 * - `deny`: a private topic of somebody else.
 * - `allow`: reading a public topic, or one's own private topic.
 * - `inherit`: decide by the agent / group, as for every topic whose
 *   visibility is `null`. Writing (`use`) always lands here when the topic is
 *   not denied — a write runs the agent, so it keeps needing that agent's
 *   `use` access whatever the topic's visibility.
 *
 * Pure: it reads the row only, so it costs no query.
 */
export const decideTopicVisibility = (
  row: Pick<TopicAccessRow, 'userId' | 'visibility' | 'workspaceId'>,
  viewer: { userId: string; workspaceId: string },
  action: 'use' | 'view',
): 'allow' | 'deny' | 'inherit' => {
  const visibility = ownTopicVisibility(row, viewer.workspaceId);
  if (!visibility) return 'inherit';
  if (visibility === 'private' && row.userId !== viewer.userId) return 'deny';
  return action === 'view' ? 'allow' : 'inherit';
};

/** Resolve topics that follow their agent / group to the resources that gate them. */
const resolveTopicRowTargets = async (
  ctx: Pick<ConversationGuardCtx, 'db' | 'workspaceId'>,
  rows: TopicAccessRow[],
): Promise<ResolvedConversationTarget[]> => {
  if (!ctx.workspaceId || rows.length === 0) return [];

  // Backwards-compatible topics may carry only `sessionId` — resolve those
  // through `agentsToSessions`, otherwise a session-backed topic would pass an
  // empty target and skip the guard entirely.
  const unresolvedSessionIds = [
    ...new Set(
      rows
        .filter((row) => !row.agentId && !row.groupId && row.sessionId)
        .map((row) => row.sessionId!),
    ),
  ];
  const sessionTargets: ConversationTarget[] =
    unresolvedSessionIds.length > 0
      ? await ctx.db
          .select({ agentId: agentsToSessions.agentId })
          .from(agentsToSessions)
          .where(inArray(agentsToSessions.sessionId, unresolvedSessionIds))
      : [];

  return resolveConversationTargets(ctx, [...rows, ...sessionTargets]);
};

const assertCanAccessTopicTargets = async (
  ctx: ConversationGuardCtx,
  refs: readonly TopicAccessRef[],
  action: 'use' | 'view',
): Promise<ResolvedConversationTarget[]> => {
  const workspaceId = ctx.workspaceId ?? undefined;
  if (!workspaceId || refs.length === 0) return [];

  const rows = await loadTopicAccessRows(ctx.db, refs);
  const inherited: TopicAccessRow[] = [];
  for (const row of rows) {
    const verdict = decideTopicVisibility(row, { userId: ctx.userId, workspaceId }, action);
    if (verdict === 'deny') {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `You do not have permission to ${action} this topic`,
      });
    }
    if (verdict === 'inherit') inherited.push(row);
  }

  const resolved = await resolveTopicRowTargets(ctx, inherited);
  for (const { meta, resourceId, resourceType } of resolved) {
    await assertCanPerformResourceAction({
      action,
      db: ctx.db,
      grantedPermissions: ctx.grantedPermissions,
      meta,
      resourceId,
      resourceType,
      userId: ctx.userId,
      workspaceId,
    });
  }

  return resolved;
};

/**
 * Assert `use` access to topics: the topic's own visibility first (a private
 * topic of somebody else is refused), then the owning agent/group's `use`.
 *
 * Pass the loaded row instead of the id when the caller already holds it, so
 * the topic is not read again.
 *
 * Returns the conversation resources it actually checked. An EMPTY result is
 * not an approval: a topic with no agent, group or resolvable session backs no
 * resource, so there was nothing to gate on. Callers whose mutation reaches
 * beyond the conversation — publishing a share link, say — must fail closed on
 * that instead of reading the vacuous pass as authorization.
 */
export const assertCanUseTopicTargets = async (
  ctx: ConversationGuardCtx,
  topicRefs: readonly TopicAccessRef[],
): Promise<ResolvedConversationTarget[]> => assertCanAccessTopicTargets(ctx, topicRefs, 'use');

/**
 * Assert `view` access to topics: the topic's own visibility decides when it
 * is set, otherwise the owning agent/group's `view`. Pass the loaded row instead
 * of the id when the caller already holds it.
 */
export const assertCanViewTopicTargets = async (
  ctx: ConversationGuardCtx,
  topicRefs: readonly TopicAccessRef[],
): Promise<ResolvedConversationTarget[]> => assertCanAccessTopicTargets(ctx, topicRefs, 'view');

/**
 * Whether the caller may view a topic it loaded by a caller-supplied id — the
 * check every by-id topic read (detail, transcript, context, `<refer_topic>`)
 * goes through before returning anything from it.
 *
 * The decision runs in the topic's OWN scope, not the caller's: a workspace run
 * may be handed one of the user's personal topic ids (`TopicReferenceService`
 * falls back to the personal scope), and a personal topic must not be read as a
 * workspace one. Such a row was only reachable through the personal ownership
 * WHERE, so it passes. A topic of a workspace other than the caller's fails
 * closed — the caller's grants say nothing about it.
 *
 * Reads the given row; it never re-reads the topic.
 */
export const canViewTopic = async (
  ctx: ConversationGuardCtx,
  topic: TopicAccessRow,
): Promise<boolean> => {
  if (!topic.workspaceId) return true;
  if (topic.workspaceId !== ctx.workspaceId) return false;

  try {
    await assertCanViewTopicTargets(ctx, [topic]);
    return true;
  } catch (error) {
    if (error instanceof TRPCError && (error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND')) {
      return false;
    }
    throw error;
  }
};

/**
 * Resolve one set of topic resources, then evaluate every active recipient
 * against that shared metadata. `view` is the minimum resource access level,
 * so supplying it avoids re-reading the same General-access row per user.
 * A topic's own visibility decides without any further read.
 */
export const filterUserIdsByTopicViewAccess = async (
  ctx: Pick<ConversationGuardCtx, 'db' | 'workspaceId'>,
  topicIds: string[],
  userIds: string[],
): Promise<string[]> => {
  const workspaceId = ctx.workspaceId ?? undefined;
  const uniqueUserIds = [...new Set(userIds)];
  if (!workspaceId || uniqueUserIds.length === 0) return [];

  const [rows, permissionsByUserId] = await Promise.all([
    loadTopicAccessRows(ctx.db, topicIds),
    RbacModel.getWorkspaceUsersPermissions({
      db: ctx.db,
      requireMembership: true,
      userIds: uniqueUserIds,
      workspaceId,
    }),
  ]);
  // Rows with their own visibility never consult the agent / group for `view`.
  const governed = rows.filter((row) => ownTopicVisibility(row, workspaceId));
  const resolvedTargets = await resolveTopicRowTargets(
    ctx,
    rows.filter((row) => !ownTopicVisibility(row, workspaceId)),
  );
  const activeUserIds = uniqueUserIds.filter((userId) => permissionsByUserId.has(userId));
  const access = await Promise.all(
    activeUserIds.map(async (userId) => {
      const refused = governed.some(
        (row) => decideTopicVisibility(row, { userId, workspaceId }, 'view') === 'deny',
      );
      if (refused) return false;

      const grantedPermissions = permissionsByUserId.get(userId)!;
      const checks = await Promise.all(
        resolvedTargets.map(({ meta, resourceId, resourceType }) =>
          canPerformResourceAction({
            action: 'view',
            db: ctx.db,
            effectiveAccessLevel: 'view',
            grantedPermissions,
            meta,
            resourceId,
            resourceType,
            userId,
            workspaceId,
          }),
        ),
      );
      return checks.every(Boolean);
    }),
  );

  return activeUserIds.filter((_, index) => access[index]);
};

/** A conversation reference for {@link createConversationViewFilter}. */
export interface ConversationVisibilityRef extends ConversationTarget {
  /**
   * The hit's topic row when the caller already holds it (topic search). Its
   * own visibility then decides before the conversation, at no extra query.
   * A full {@link TopicAccessRow} also spares a topic-keyed ref its lookup.
   */
  topic?: Pick<TopicAccessRow, 'userId' | 'visibility' | 'workspaceId'> | TopicAccessRow | null;
  /** Fallback owner when the row carries no direct `agentId` / `groupId`. */
  topicId?: string | null;
}

/**
 * The {@link createConversationViewFilter} ref of a topic row the caller
 * already loaded. The row travels with the ref, so its own visibility is
 * decided without re-reading it, and its agent / group is resolved once per
 * conversation for the whole page.
 *
 * Only a legacy topic linked through nothing but its `sessionId` is keyed by
 * its id: the filter resolves the session through that topic. A topic with no
 * agent, group or session backs no resource, so only its own visibility decides.
 */
export const topicViewRef = (topic: TopicAccessRow): ConversationVisibilityRef => {
  if (topic.agentId || topic.groupId) {
    return { agentId: topic.agentId, groupId: topic.groupId, topic };
  }
  return topic.sessionId ? { topic, topicId: topic.id } : { topic };
};

const isTopicAccessRow = (
  topic: NonNullable<ConversationVisibilityRef['topic']>,
): topic is TopicAccessRow => 'id' in topic && 'sessionId' in topic;

const conversationVisibilityKey = (ref: ConversationVisibilityRef): string =>
  ref.agentId || ref.groupId
    ? `conversation:${ref.agentId ?? ''}:${ref.groupId ?? ''}`
    : `topic:${ref.topicId ?? ''}`;

/**
 * Read-side counterpart of the `assert…` guards, for surfaces that list many
 * conversations at once (search). The assert variants stop at the first
 * refusal — right for a single requested id, wrong for a result page, where it
 * would either blank valid hits or leak the ones past the refusal.
 *
 * Every distinct conversation in `refs` is resolved once and evaluated against
 * the caller's workspace grants and the resource's General-access row; the
 * returned predicate then answers `view` for a ref without further round trips.
 * Ownership alone (`buildWorkspaceWhere`) is not authorization: a workspace
 * member reads every member's rows, so a hit must additionally carry `view` on
 * the agent/group that owns it.
 *
 * A topic's own visibility decides first whenever it is at hand: a ref that
 * carries its `topic` row is decided from that row, and the topic-keyed refs
 * that carry none are read together in one query. A message hit must carry its
 * topic row for a private topic to be refused: one with only `agentId` /
 * `groupId` is decided per conversation, so pass the topic the hit was read
 * with (a join, never a query per hit).
 *
 * Refs resolving to no resource of this workspace are a vacuous pass, matching
 * {@link assertCanViewTopicTargets}: a topic backed by no agent, group or
 * resolvable session has nothing to gate, and the row is still scoped by the
 * model's ownership WHERE. Personal mode (no workspaceId) is a no-op.
 */
export const createConversationViewFilter = async (
  ctx: ConversationGuardCtx,
  refs: ConversationVisibilityRef[],
): Promise<(ref: ConversationVisibilityRef) => boolean> => {
  const workspaceId = ctx.workspaceId ?? undefined;
  if (!workspaceId || refs.length === 0) return () => true;

  const viewer = { userId: ctx.userId, workspaceId };
  const carriedVerdict = (ref: ConversationVisibilityRef) =>
    ref.topic ? decideTopicVisibility(ref.topic, viewer, 'view') : 'inherit';

  // A ref whose carried topic already decides never reaches its agent / group.
  const distinct = new Map<string, ConversationVisibilityRef>();
  for (const ref of refs) {
    if (carriedVerdict(ref) === 'inherit') distinct.set(conversationVisibilityKey(ref), ref);
  }

  const verdicts = new Map<string, boolean>();
  const isVisible = (ref: ConversationVisibilityRef) => {
    const topicVerdict = carriedVerdict(ref);
    if (topicVerdict !== 'inherit') return topicVerdict === 'allow';
    return verdicts.get(conversationVisibilityKey(ref)) ?? true;
  };
  if (distinct.size === 0) return isVisible;

  // One read for the whole page; every verdict below is a comparison on the
  // same grants plus the resource's own General-access row.
  const grantedPermissions =
    ctx.grantedPermissions ??
    (await resolveWorkspaceGrantedPermissions({ db: ctx.db, userId: ctx.userId, workspaceId }));

  const resourceVerdicts = new Map<string, boolean>();
  const canViewResource = async (target: ResolvedConversationTarget): Promise<boolean> => {
    const key = `${target.resourceType}:${target.resourceId}`;
    const cached = resourceVerdicts.get(key);
    if (cached !== undefined) return cached;

    const verdict = await canPerformResourceAction({
      action: 'view',
      db: ctx.db,
      effectiveAccessLevel: 'view',
      grantedPermissions,
      meta: target.meta,
      resourceId: target.resourceId,
      resourceType: target.resourceType,
      userId: ctx.userId,
      workspaceId,
    });
    resourceVerdicts.set(key, verdict);
    return verdict;
  };

  // Topic-keyed refs: use the row the caller holds, and read the rest at once.
  const topicRows = new Map<string, TopicAccessRow>();
  const unloadedTopicIds: string[] = [];
  for (const ref of distinct.values()) {
    if (ref.agentId || ref.groupId || !ref.topicId) continue;
    if (ref.topic && isTopicAccessRow(ref.topic) && ref.topic.id === ref.topicId) {
      topicRows.set(ref.topicId, ref.topic);
    } else {
      unloadedTopicIds.push(ref.topicId);
    }
  }
  for (const row of await loadTopicAccessRows(ctx.db, unloadedTopicIds)) {
    topicRows.set(row.id, row);
  }

  for (const [key, ref] of distinct) {
    let resolved: ResolvedConversationTarget[] = [];
    if (ref.agentId || ref.groupId) {
      resolved = await resolveConversationTargets(ctx, [
        { agentId: ref.agentId, groupId: ref.groupId },
      ]);
    } else if (ref.topicId) {
      const row = topicRows.get(ref.topicId);
      const topicVerdict = row ? decideTopicVisibility(row, viewer, 'view') : 'inherit';
      if (topicVerdict !== 'inherit') {
        verdicts.set(key, topicVerdict === 'allow');
        continue;
      }
      resolved = row ? await resolveTopicRowTargets(ctx, [row]) : [];
    }

    let verdict = true;
    for (const target of resolved) {
      if (!(await canViewResource(target))) {
        verdict = false;
        break;
      }
    }
    verdicts.set(key, verdict);
  }

  return isVisible;
};

/**
 * Resolve session ids to their linked agents via `agentsToSessions` and assert
 * `use` access — for session-scoped bulk writes that never see a topic id.
 */
export const assertCanUseSessionTargets = async (
  ctx: ConversationGuardCtx,
  sessionIds: string[],
): Promise<void> => {
  if (!ctx.workspaceId || sessionIds.length === 0) return;

  const targets: ConversationTarget[] = await ctx.db
    .select({ agentId: agentsToSessions.agentId })
    .from(agentsToSessions)
    .where(inArray(agentsToSessions.sessionId, sessionIds));

  await assertCanUseConversationTargets(ctx, targets);
};

/**
 * Guard every authority-bearing field accepted by message creation. Explicit
 * agent/group ids are not authoritative: a caller may omit or forge them while
 * appending through an existing topic or parent message, so all three sources
 * are checked independently.
 */
export const assertCanUseCreateMessageTargets = async (
  ctx: ConversationGuardCtx,
  createMessages: CreateMessageTarget[],
): Promise<void> => {
  if (!ctx.workspaceId || createMessages.length === 0) return;

  const topicIds = [
    ...new Set(createMessages.map((message) => message.topicId).filter(Boolean) as string[]),
  ];
  const parentIds = [
    ...new Set(createMessages.map((message) => message.parentId).filter(Boolean) as string[]),
  ];

  await Promise.all([
    assertCanUseConversationTargets(ctx, createMessages),
    assertCanUseTopicTargets(ctx, topicIds),
    assertCanUseMessageTargets(ctx, parentIds),
  ]);
};
