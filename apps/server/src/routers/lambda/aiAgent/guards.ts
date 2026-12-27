import { TRPCError } from '@trpc/server';
import { and, eq, isNull } from 'drizzle-orm';

import { agentOperations, topics, workspaceMembers } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { createAgentStateManager } from '@/server/modules/AgentRuntime/factory';
import {
  assertCanUseMessageTargets,
  assertCanUseTopicTargets,
} from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';

export const resolveHeteroTopicWorkspace = async (params: {
  db: LobeChatDatabase;
  requestedWorkspaceId?: string | null;
  topicId: string;
  userId: string;
}) => {
  const { db, requestedWorkspaceId, topicId, userId } = params;
  const [topic] = await db
    .select({ userId: topics.userId, workspaceId: topics.workspaceId })
    .from(topics)
    .where(and(eq(topics.id, topicId), notTrashed(topics.isDeleted)))
    .limit(1);

  if (!topic || (requestedWorkspaceId != null && requestedWorkspaceId !== topic.workspaceId)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Topic is outside the caller scope' });
  }

  if (!topic.workspaceId) {
    if (topic.userId !== userId) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Topic is outside the caller scope' });
    }
    return undefined;
  }

  const [membership] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, topic.workspaceId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .limit(1);

  if (!membership) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Topic is outside the caller scope' });
  }

  return topic.workspaceId;
};

/**
 * Workspace `use` guard for operation-keyed endpoints: resolve the operation
 * row to its agent and run the same `use` guard. Operations without an agent
 * (detached / legacy rows) fall through — there is no resource to guard.
 * No-op in personal mode (no workspaceId).
 */
export const assertCanUseOperationAgent = async (params: {
  db: LobeChatDatabase;
  operationId: string;
  userId: string;
  workspaceId?: string | null;
}) => {
  const { db, operationId, userId, workspaceId } = params;
  if (!workspaceId) return;

  const [row] = await db
    .select({ agentId: agentOperations.agentId })
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId))
    .limit(1);
  if (!row?.agentId) return;

  await assertCanUseWorkspaceAgent({
    agentId: row.agentId,
    db,
    userId,
    workspaceId,
  });
};

const operationNotFound = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'Operation not found' });

/**
 * A stop of an id known nowhere can still reach a device run through the
 * named topic's `runningOperation` marker, and every member of a workspace
 * reads that topic. So the caller needs `use` on what the topic belongs to.
 * A topic with no agent, group or resolvable session gives that check nothing
 * to gate on (an empty result, not an approval): only the member who created
 * the topic may stop through it then.
 *
 * Personal mode needs no check: the stop reads the topic in the caller's own
 * scope. A topic outside the caller's workspace is never read by the stop
 * either, so it is let through to the same `success: false`.
 */
const assertCanStopThroughTopic = async (params: {
  db: LobeChatDatabase;
  topicId?: string | null;
  userId: string;
  workspaceId?: string | null;
}) => {
  const { db, topicId, userId, workspaceId } = params;
  if (!topicId || !workspaceId) return;

  const [topic] = await db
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
    .where(and(eq(topics.id, topicId), eq(topics.workspaceId, workspaceId)))
    .limit(1);
  if (!topic) return;

  const resolved = await assertCanUseTopicTargets({ db, userId, workspaceId }, [topic]);
  if (resolved.length === 0 && topic.userId !== userId) throw operationNotFound();
};

/**
 * Gate for operation-keyed control endpoints (start, interrupt, resume a parked
 * approval): the id alone must not let a caller steer someone else's run.
 *
 * Allowed: the user who started the operation, or — for a workspace run — a
 * member of the SAME workspace with `use` access to its agent. A teammate's
 * workspace run with no agent (e.g. the agent was deleted) has nothing to
 * check `use` against, so only its starter may control it.
 * The initial operation insert is non-fatal, so a live run may only exist in
 * runtime metadata; its starter is then the only one allowed. An id known to
 * neither side is left to the endpoint only for a stop (`requireKnownOperation`
 * unset): stopping nothing is harmless, keeps retried stops idempotent, and
 * still reaches a device-hosted run whose row insert failed (those keep no
 * runtime metadata). Such a stop still finds that run through the topic's
 * `runningOperation` marker, so a `topicId` sent with it is checked first
 * (`assertCanStopThroughTopic`).
 * Resume and start queue work that runs later, so they fail closed instead. A runtime read that fails is an error for every caller,
 * never an unknown id.
 * Everything else resolves as NOT_FOUND so the endpoint does not confirm
 * which ids exist.
 *
 * Agent Share runs execute under the CREATOR's userId on behalf of a visitor
 * (a visitor topic, or `streamOwnerUserId` in runtime metadata). They are
 * controlled through the share endpoints only, so neither side can reach them
 * here — the same exclusion the operation read guard applies.
 */
export const assertCanControlOperation = async (params: {
  db: LobeChatDatabase;
  operationId: string;
  /** Reject an id found neither in the database nor in runtime metadata. */
  requireKnownOperation?: boolean;
  /** The conversation the caller names alongside the id (a stop's device route). */
  topicId?: string | null;
  userId: string;
  workspaceId?: string | null;
}) => {
  const { db, operationId, requireKnownOperation, topicId, userId, workspaceId } = params;

  const [row] = await db
    .select({
      agentId: agentOperations.agentId,
      shareVisitorId: topics.senderId,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(agentOperations)
    .leftJoin(topics, eq(topics.id, agentOperations.topicId))
    .where(eq(agentOperations.id, operationId))
    .limit(1);

  if (row) {
    if (row.shareVisitorId) throw operationNotFound();
    if (row.userId === userId) return;
    if (!row.workspaceId || !workspaceId || row.workspaceId !== workspaceId) {
      throw operationNotFound();
    }
    if (!row.agentId) throw operationNotFound();
    await assertCanUseWorkspaceAgent({ agentId: row.agentId, db, userId, workspaceId });
    return;
  }

  // A failed runtime read throws instead of reading as "unknown id": an
  // unknown id may pass through to a stop, a lookup that failed may not.
  const metadata = await createAgentStateManager().getOperationMetadata(operationId, {
    throwOnError: true,
  });
  if (metadata?.streamOwnerUserId) throw operationNotFound();
  if (!metadata?.userId) {
    if (requireKnownOperation) throw operationNotFound();
    await assertCanStopThroughTopic({ db, topicId, userId, workspaceId });
    return;
  }
  if (metadata.userId !== userId) throw operationNotFound();
};

/**
 * Resolve client-supplied conversation ids before an agent run writes through
 * AiAgentService. Checking only the requested agent/group is insufficient: an
 * existing topic or parent message can belong to a different, view-only
 * workspace resource.
 */
export const assertCanUseAgentRunConversation = async (params: {
  db: LobeChatDatabase;
  messageIds?: Array<string | null | undefined>;
  /**
   * The topic a new topic is opened from (`openedByTopicId`): it receives the
   * new topic's reports and is woken by them, so it needs `use` like the
   * conversation itself.
   */
  openedByTopicId?: string | null;
  topicId?: string | null;
  userId: string;
  workspaceId?: string | null;
}) => {
  const { db, messageIds = [], openedByTopicId, topicId, userId, workspaceId } = params;
  if (!workspaceId) return;

  const uniqueMessageIds = [...new Set(messageIds.filter(Boolean) as string[])];
  const topicIds = [...new Set([topicId, openedByTopicId].filter(Boolean) as string[])];
  // Fixed two-call tuple, not a per-id fan-out: both guards resolve their ids
  // in one batched `inArray` query.
  await Promise.all([
    assertCanUseTopicTargets({ db, userId, workspaceId }, topicIds),
    assertCanUseMessageTargets({ db, userId, workspaceId }, uniqueMessageIds),
  ]);
};
