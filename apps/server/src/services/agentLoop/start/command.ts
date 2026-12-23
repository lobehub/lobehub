import { randomBytes } from 'node:crypto';

import { and, eq } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hasLoopState } from '@/database/utils/operationSource';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import { sha256 } from '../host/seal';
import { directCommandId, hostTurnId } from '../identity';

/** One request to start a turn. Repeating it must not start another. */
export interface Command {
  digest: string;
  /** What the turn remembers its cause as. */
  id: string;
  turnId: string;
}

const digestOf = (
  params: InternalExecAgentParams,
  agentId: string,
  operationTaskId: string | undefined,
) => {
  const { appContext, loopSource, shareGate } = params;
  const newThread = appContext?.threadId ? undefined : appContext?.newThread;
  return sha256(
    JSON.stringify([
      agentId,
      shareGate && {
        agentId: shareGate.agentId,
        shareId: shareGate.shareId,
        visitorUserId: shareGate.visitorUserId,
      },
      loopSource?.kind,
      operationTaskId,
      params.trigger,
      params.instructions,
      appContext?.topicId,
      params.prompt,
      params.model,
      params.provider,
      params.clientIds,
      params.userMessage,
      params.title,
      params.parentMessageId,
      params.fileIds,
      params.selectedToolIds,
      params.selectedSkillIds,
      params.deviceId,
      appContext?.threadId,
      newThread && {
        parent: newThread.parentThreadId,
        source: newThread.sourceMessageId,
        title: newThread.title,
        type: newThread.type,
      },
      { directory: appContext?.projectWorkingDirectoryId, project: appContext?.projectId },
      params.sourceOperationId,
      params.historyRev,
    ]),
  );
};

/**
 * Which turn a request starts. Requests that carry an identity always name the
 * same turn. The others cannot be repeated, so each gets a turn of its own.
 */
export function commandOf(
  owner: { userId: string; workspaceId?: string },
  params: InternalExecAgentParams,
  agentId: string,
  operationTaskId?: string,
): Command {
  const { appContext, clientIds, loopSource, reservedOperationId } = params;
  const digest = digestOf(params, agentId, operationTaskId);
  if (reservedOperationId)
    return {
      digest,
      id: params.commandId ?? `reserved:${reservedOperationId}`,
      turnId: reservedOperationId,
    };
  if (loopSource?.kind === 'child')
    return { digest, id: `child:${loopSource.dispatchId}`, turnId: loopSource.turnId };

  // A queued message was accepted before. Its ID survives every delivery.
  const id =
    params.legacySteerDelivery && clientIds?.userMessageId
      ? `queued:${sha256(
          JSON.stringify([
            appContext?.topicId,
            appContext?.threadId ?? null,
            clientIds.userMessageId,
          ]),
        )}`
      : directCommandId(params, agentId, params.shareGate);
  if (id) return { digest, id, turnId: hostTurnId(owner, id) };
  const turnId = `op_go_${randomBytes(16).toString('hex')}`;
  return { digest, id: turnId, turnId };
}

/** Whether a command already started its turn, which only the first answer may describe. */
export async function wasAccepted(
  { db, ...owner }: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  commandId: string,
) {
  const [turn] = await db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(and(eq(agentOperations.id, hostTurnId(owner, commandId)), hasLoopState()));
  return !!turn;
}
