import type { MessageModel } from '@/database/models/message';
import { HumanApprovalAlreadyResolvedError } from '@/database/models/message';
import type { AgentOperationItem } from '@/database/schemas';

import { STOPPED_TOOL_CONTENT } from '../helpers/agentFactory';
import { StopPendingApprovalRejectedError } from './errors';

export interface StoppedBatch {
  approvalResolutionRequestId?: string;
  batchId: string;
  toolMessageIds: string[];
  topicId: string;
}

/** Checks a stop of a parked batch and marks its cards. A repeated request passes again. */
export async function settleStoppedBatch(
  messageModel: MessageModel,
  operation: Pick<AgentOperationItem, 'id' | 'status' | 'topicId'>,
  { approvalResolutionRequestId, batchId, toolMessageIds, topicId }: StoppedBatch,
) {
  const operationId = operation.id;
  if (
    operation.topicId !== topicId ||
    (operation.status !== 'waiting_for_human' && operation.status !== 'interrupted')
  ) {
    throw new StopPendingApprovalRejectedError(
      'not_parked_owner',
      'stopPendingApproval: operation is not the parked owner of this topic',
    );
  }

  // Validate identity and complete sealed-batch membership before the atomic
  // claim. The caller cannot stop a hand-picked subset or a stale batch from
  // another parked operation.
  const targets: { alreadyClaimed: boolean; id: string }[] = [];
  for (const toolMessageId of toolMessageIds) {
    const message = await messageModel.findById(toolMessageId);
    if (!message) {
      throw new StopPendingApprovalRejectedError(
        'tool_message_not_found',
        `stopPendingApproval: tool message not found: ${toolMessageId}`,
      );
    }
    if (message.role !== 'tool') {
      throw new StopPendingApprovalRejectedError(
        'not_tool_message',
        `stopPendingApproval.toolMessageIds must point at role='tool' messages, got role='${message.role}'`,
      );
    }
    if (message.topicId !== topicId) {
      throw new StopPendingApprovalRejectedError(
        'topic_mismatch',
        'stopPendingApproval: topicId does not match the target tool message',
      );
    }
    const plugin = await messageModel.findMessagePlugin(toolMessageId);
    const intervention = plugin?.intervention;
    if (
      !intervention ||
      intervention.operationId !== operationId ||
      intervention.batchId !== batchId
    ) {
      throw new StopPendingApprovalRejectedError(
        'not_in_batch',
        'stopPendingApproval: target is not in the requested batch',
      );
    }
    const alreadyClaimed =
      intervention.status === 'aborted' &&
      Boolean(approvalResolutionRequestId) &&
      intervention.resolutionRequestId === approvalResolutionRequestId;
    if (intervention.status !== 'pending' && !alreadyClaimed) {
      throw new HumanApprovalAlreadyResolvedError(toolMessageId);
    }
    targets.push({ alreadyClaimed, id: toolMessageId });
  }

  const fullBatchIds = (await messageModel.listMessagePluginsByTopic(topicId))
    .filter(
      (plugin) =>
        plugin.intervention?.operationId === operationId &&
        plugin.intervention?.batchId === batchId,
    )
    .map(({ id }) => id)
    .sort();
  const requestedIds = targets.map(({ id }) => id).sort();
  if (
    fullBatchIds.length !== requestedIds.length ||
    fullBatchIds.some((id, index) => id !== requestedIds[index])
  ) {
    throw new StopPendingApprovalRejectedError(
      'incomplete_batch',
      'stopPendingApproval: targets must cover the complete sealed batch',
    );
  }

  const alreadyClaimedCount = targets.filter(({ alreadyClaimed }) => alreadyClaimed).length;
  // The batch is claimed in one transaction, so a partial claim is corrupted
  // state rather than a race the caller lost: it stays a server fault.
  if (alreadyClaimedCount !== 0 && alreadyClaimedCount !== targets.length) {
    throw new Error('stopPendingApproval: batch has a partial resolution claim');
  }
  if (operation.status === 'interrupted' && alreadyClaimedCount !== targets.length) {
    throw new StopPendingApprovalRejectedError(
      'unsettled_batch_members',
      'stopPendingApproval: interrupted operation has unsettled batch members',
    );
  }

  await messageModel.resolveHumanApproval(
    targets.map((target) => ({
      content: STOPPED_TOOL_CONTENT,
      id: target.id,
      intervention: {
        ...(approvalResolutionRequestId && {
          resolutionRequestId: approvalResolutionRequestId,
        }),
        status: 'aborted',
      },
    })),
    { publishResult: true },
  );
}
