import type { AgentState } from '@lobechat/agent-runtime';
import { buildSentAt } from '@lobechat/prompts';
import { channelRunMetadata, RequestTrigger } from '@lobechat/types';
import debug from 'debug';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';

import type { ComposerRunContext } from '../composerRun';
import { createUserTurnAnchor } from '../pipeline/resolveUserMessageParentId';
import { buildUserTurnMetadata } from '../pipeline/userTurnMetadata';
import { followUpsSentAt } from '../sentAt';
import { canJoinTurn } from './eligibility';
import { createFollowUpModeResolver, takeLeadingSteers } from './entryFollowUpMode';
import {
  ackFollowUps,
  checkFollowUpAccess,
  drainOwnFollowUps,
  mergeQueuedFollowUps,
  type QueuedFollowUp,
  returnFollowUps,
  takeSameSenderFollowUps,
} from './index';

const log = debug('lobe-server:steer-queue');

export const canJoinRunningTurn = (entry: QueuedFollowUp, state: AgentState) =>
  canJoinTurn(entry, {
    acceptsArtboardWorks: state.host?.acceptsArtboardWorks,
    acceptsFileWorks: state.host?.acceptsFileWorks,
    acceptsImageToolErrorCard: state.host?.acceptsImageToolErrorCard,
    agentId: state.origin?.agentId,
    clientProtocol: state.host?.clientProtocol,
    deviceId: state.binding?.device?.id,
    llmExecutor: state.host?.llmExecutor,
    userInterventionConfig:
      state.principal?.policy?.userIntervention ?? state.userInterventionConfig,
  });

/**
 * The run is at a decision point right before its next LLM call: take the
 * follow-ups queued behind it into the run as one steer user message, anchored
 * where a composer send would anchor it, so the model reads them on this very
 * step. The leading follow-ups that can join are taken (queue order is kept);
 * the rest go back to the head of the queue for the hand-back.
 *
 * @returns the persisted user message, or `undefined` when nothing joined
 */
export const injectQueuedFollowUp = async (
  ctx: Pick<ComposerRunContext, 'db' | 'userId' | 'workspaceId'>,
  params: { operationId: string; scope: SteerQueueScope; state: AgentState },
): Promise<{ messageId: string } | undefined> => {
  const { operationId, scope, state } = params;

  const drained = await drainOwnFollowUps(ctx, scope, operationId);
  const { entries } = drained;
  if (entries.length === 0) return;

  // A person's follow-up sent in Queue mode waits for the run end, and so does
  // what follows it; a parent's steer of its sub-agent always joins.
  const resolveMode = createFollowUpModeResolver(ctx.db, ctx.userId);
  const joinable = await takeLeadingSteers(
    entries,
    resolveMode,
    (entry) => canJoinRunningTurn(entry, state),
    (entry) => !!entry.subAgentSteer,
  );
  // One author per message: a different sender's follow-ups wait their turn.
  const { agentSender, externalOrigin, taken: joining } = takeSameSenderFollowUps(joinable);
  const held = entries.filter((entry) => !joining.includes(entry));
  // Back at the head, for the hand-back at the next decision point. Should
  // that fail, they stay in the batch and return when it lapses.
  await returnFollowUps(scope, drained, held, 'needs a turn of its own');
  if (joining.length === 0) return;

  const request = mergeQueuedFollowUps(joining);

  try {
    if ((await checkFollowUpAccess(ctx, request, scope)) === 'denied') {
      console.error(
        '[injectQueuedFollowUp] dropped %d queued follow-ups for %s: access revoked',
        joining.length,
        operationId,
      );
      await ackFollowUps(scope, drained);
      return;
    }

    if (agentSender || externalOrigin) {
      const recorded = await new AgentOperationModel(
        ctx.db,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ).mergeMetadata(operationId, channelRunMetadata({ requesterAuthored: false }));
      if (!recorded) {
        await returnFollowUps(scope, drained, joining, 'operation unavailable');
        return;
      }
    }

    const messageModel = new MessageModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
    const groupId = request.appContext?.groupId ?? undefined;
    const parentId = await createUserTurnAnchor(messageModel, {
      allowShareVisitor: false,
      groupId,
      threadId: scope.threadId ?? null,
      topicId: scope.topicId,
    }).resolveParentId();

    const message = await messageModel.create({
      agentId: state.origin?.agentId,
      content: request.prompt,
      editorData: request.userMessage?.editorData,
      groupId,
      metadata: buildUserTurnMetadata({
        agentSender,
        externalOrigin,
        // Sent when typed, in the run's timezone, not when the run took it.
        sentAt: buildSentAt(followUpsSentAt(joining), state.world?.userTimezone),
        steer: true,
        steerOperationId: operationId,
        trigger: request.trigger ?? RequestTrigger.Chat,
      }),
      parentId,
      role: 'user',
      threadId: scope.threadId ?? undefined,
      topicId: scope.topicId,
    });

    log('[%s] Joined %d queued follow-ups as %s', operationId, joining.length, message.id);
    await ackFollowUps(scope, drained);
    return { messageId: message.id };
  } catch (error) {
    await returnFollowUps(scope, drained, joining, error);
    return;
  }
};
