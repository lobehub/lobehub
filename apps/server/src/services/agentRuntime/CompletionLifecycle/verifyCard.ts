import debug from 'debug';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import { VerifyRunModel } from '@/database/models/verifyRun';

import type { CompletionLifecycleDeps } from './types';

const log = debug('lobe-server:completion-lifecycle');

/**
 * Insert a `role='verify'` message that renders the Agent Run delivery-checker
 * card (plan + results, read off `metadata.verifyOperationId`). Only created
 * when the run actually has a verify plan. Self-guarded — failures never affect
 * the run; the card is purely additive UI.
 */
export async function createVerifyMessage(
  deps: Pick<CompletionLifecycleDeps, 'includeShareVisitor' | 'serverDB' | 'workspaceId'>,
  operationId: string,
  assistantMessageId: string | undefined,
  userId: string,
): Promise<Awaited<ReturnType<VerifyRunModel['findByOperation']>> | null | undefined> {
  try {
    const run = await new VerifyRunModel(deps.serverDB, userId, deps.workspaceId).findByOperation(
      operationId,
    );
    if (!run?.plan?.length) return null;

    const op = await new AgentOperationModel(deps.serverDB, userId).findById(operationId);
    if (!op?.topicId) return run;

    const messageModel = new MessageModel(deps.serverDB, userId, undefined, undefined, {
      includeShareVisitor: deps.includeShareVisitor,
    });
    // One card per run. A producer that retries its terminal call (a
    // heterogeneous `heteroFinish` the edge timed out) re-enters here for
    // the same operation, and each pass used to stack another card.
    if (await messageModel.findVerifyMessageByOperationId(operationId, op.topicId)) return run;

    await messageModel.create({
      agentId: op.agentId ?? undefined,
      content: '',
      groupId: op.chatGroupId ?? undefined,
      metadata: { verifyOperationId: operationId },
      parentId: assistantMessageId,
      role: 'verify',
      threadId: op.threadId ?? undefined,
      topicId: op.topicId,
    });
    return run;
  } catch (error) {
    log('createVerifyMessage failed for op %s (non-fatal): %O', operationId, error);
    return undefined;
  }
}
