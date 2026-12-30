import {
  type AgentHarnessSetting,
  chooseTopicHarness,
  isUndecidedTopic,
  type RolloutShare,
} from '@lobechat/const/harness';
import { TRPCError } from '@trpc/server';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { hasLiveTaskCallbackReservation, type TopicModel } from '@/database/models/topic';
import { agentOperations, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { isRunAlive } from '@/server/services/aiAgent/steerQueue/liveRuns';
import {
  conversationBusy,
  ForeignLiveRunError,
} from '@/server/services/aiAgent/topicStartReservation';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import { channelBinding, senderScope } from '../channelBinding';
import { rolloutRound, roundOf } from '../nextEngine';

type Owner = { userId: string; workspaceId?: string };

/**
 * Locks the topic a turn starts in, as its sender may see it. Another run may
 * hold it: a turn of this engine, or an external agent of the previous one.
 */
export async function lockTopic(
  db: LobeChatDatabase,
  owner: Owner,
  topicModel: TopicModel,
  params: InternalExecAgentParams,
  {
    binding,
    mainSpine,
    rollout,
    setting,
  }: {
    binding: unknown;
    mainSpine: boolean;
    /** The share that brings the topic, if still nobody chose for it. */
    rollout?: RolloutShare;
    setting?: AgentHarnessSetting | null;
  },
) {
  const { appContext, shareGate } = params;
  const channel = channelBinding(owner, binding);
  // Whoever opted in to conversations of visitors was already checked.
  const anySender = !shareGate && !channel && topicModel.includesShareVisitors;
  const [topic] = await db
    .select({
      agentId: topics.agentId,
      createdAt: topics.createdAt,
      groupId: topics.groupId,
      metadata: topics.metadata,
    })
    .from(topics)
    .where(
      and(
        eq(topics.id, appContext!.topicId!),
        notTrashed(topics.isDeleted),
        owner.workspaceId
          ? eq(topics.workspaceId, owner.workspaceId)
          : and(eq(topics.userId, owner.userId), isNull(topics.workspaceId)),
        anySender ? undefined : senderScope(db, owner, shareGate?.visitorUserId, channel),
      ),
    )
    .for('no key update');
  if (!topic) throw new TRPCError({ code: 'NOT_FOUND', message: 'Topic not found.' });
  const { metadata } = topic;
  // A child goes on with the round of its parent, whatever was chosen since.
  if (params.turnSource?.kind !== 'child') {
    const choice = chooseTopicHarness(setting, topic);
    // Another send may have brought it meanwhile, or its user switched it.
    const isBrought = !!rollout && !!topic.agentId && isUndecidedTopic(setting, topic);
    // Nor does a round that was reserved here before that, which its id tells for good.
    if (!isBrought && choice.harness !== 'go-v1' && !params.reservedOperationId)
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'The engine of the conversation changed. Retry this send.',
      });
    if (isBrought) await topicModel.recordHarness(appContext!.topicId!, rolloutRound(rollout));
    else if (choice.harness === 'go-v1' && metadata?.harness !== 'go-v1')
      await topicModel.recordHarness(appContext!.topicId!, roundOf(choice, topic.agentId));
  }
  if (!mainSpine) return;

  const running = metadata?.runningOperation;
  if (running && (await topicModel.isRunningOperationAlive(db, running))) {
    const [holder] = await db
      .select({ userId: agentOperations.userId })
      .from(agentOperations)
      .where(eq(agentOperations.id, running.operationId));
    if (params.interactiveStart && holder && holder.userId !== owner.userId)
      throw new ForeignLiveRunError(`Topic is driven by ${running.operationId}`);
    conversationBusy(params, 'Another turn is running in this conversation.');
  }
  // The other engine is about to start a run here.
  if (
    hasLiveTaskCallbackReservation(metadata) &&
    metadata?.taskCallbackReservation?.messageId !== params.topicStartReservationId
  )
    conversationBusy(params, 'Another run is starting in this conversation.');
}

/**
 * A thread has no mark of its own for a run of the previous engine. The caller
 * holds the start fence of the thread, so no such run can begin meanwhile.
 */
export async function requireFreeThread(
  db: LobeChatDatabase,
  { userId, workspaceId }: Owner,
  threadId: string,
  params: InternalExecAgentParams,
) {
  const candidates = await db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.threadId, threadId),
        sql`${agentOperations.status} in ('running', 'waiting_for_human', 'waiting_for_async_tool', 'waiting_for_client')`,
      ),
    );
  for (const { id } of candidates)
    if (await isRunAlive({ db, workspaceId }, userId, id))
      conversationBusy(params, 'Another run is going on in this thread.');
}
