// Fixture: a service rejects a stale or hand-built approval batch with a bare Error.
// The procedure that calls it lets it through, so the client gets a 500 for a
// state conflict (production logs 2026-12-11: aiAgent.resolveAgentInterventionBySource, 35 × 500 in one hour).
import { type MessageModel } from '@/database/models/message';

interface ApprovalDecision {
  intervention?: { operationId?: string };
  parentMessageId: string;
}

export const claimApprovalBatch = async (
  messageModel: MessageModel,
  decisions: ApprovalDecision[],
  providedSourceOperationId?: string,
) => {
  const sourceOperationIds = new Set(
    decisions
      .map(({ intervention }) => intervention?.operationId)
      .filter((id): id is string => typeof id === 'string' && !!id),
  );

  if (
    sourceOperationIds.size > 1 ||
    (providedSourceOperationId && !sourceOperationIds.has(providedSourceOperationId))
  ) {
    // alint-expect
    throw new Error('Approval targets do not match the authoritative parked operation');
  }

  const operationId = providedSourceOperationId ?? [...sourceOperationIds][0];
  return messageModel.resolveHumanApproval({
    messageIds: decisions.map(({ parentMessageId }) => parentMessageId),
    operationId,
  });
};
