import type { AgentRunLlmExecutor } from '@lobechat/agent-runtime';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import type { ClientLlmWaitItem, ResumeClientLlmWaitResult } from '@lobechat/types';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hasTurnState, withoutTurnShare } from '@/database/utils/operationSource';
import { canExecuteLlmCall } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';

import type { HostOperation } from '../host/operation';
import { noteFollowUpSettings } from '../start/followUpSettings';
import { findTurn, type TurnCaller, visitorOf } from './access';
import type { TurnServices } from './services';

/** `metadata.turn.clientWait`: the call of a model that waits for a client of the user. */
export interface ClientWaitNote {
  assistantMessageId: string;
  callId: string;
  expiresAt: string;
  parkedAt: string;
  provider: string;
  reason: string;
}

const waiting = 'waiting_for_client';
/** As many as the previous engine lists. */
const most = 20;

const noteOf = ({ metadata }: Pick<HostOperation, 'metadata'>) =>
  (metadata?.turn as { clientWait?: ClientWaitNote } | undefined)?.clientWait;

/** The turns of the user that a client can go on with, newest first. */
export async function listWaitingTurns(
  db: LobeChatDatabase,
  { userId, workspaceId }: TurnCaller,
  providers?: string[],
): Promise<ClientLlmWaitItem[]> {
  const provider = sql<string>`${agentOperations.metadata} #>> '{turn,clientWait,provider}'`;
  const rows = await db
    .select()
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.status, waiting),
        eq(agentOperations.userId, userId),
        workspaceId
          ? eq(agentOperations.workspaceId, workspaceId)
          : isNull(agentOperations.workspaceId),
        hasTurnState(),
        withoutTurnShare(),
        providers && inArray(provider, providers),
      ),
    )
    .orderBy(desc(agentOperations.createdAt))
    .limit(most);
  return rows.flatMap((row) => {
    const wait = noteOf(row);
    return wait
      ? [
          {
            agentId: row.agentId ?? undefined,
            assistantMessageId: wait.assistantMessageId,
            expiresAt: wait.expiresAt,
            operationId: row.id,
            provider: wait.provider,
            threadId: row.threadId ?? undefined,
            topicId: row.topicId ?? undefined,
          },
        ]
      : [];
  });
}

/**
 * Lets a turn go on with the calling client as the one that runs its models. Of
 * several clients the first one gets it.
 */
export async function resumeWaitingTurn(
  { db, signal }: Pick<TurnServices, 'db' | 'signal'>,
  { userId, workspaceId }: TurnCaller,
  { llmExecutor, operationId }: { llmExecutor: AgentRunLlmExecutor; operationId: string },
): Promise<ResumeClientLlmWaitResult> {
  const operation = await findTurn(db, operationId);
  const wait = noteOf(operation);
  if (
    !wait ||
    operation.userId !== userId ||
    operation.workspaceId !== (workspaceId ?? null) ||
    visitorOf(operation) ||
    Date.parse(wait.expiresAt) <= Date.now() ||
    // It would be asked, and the turn would wait for it in vain.
    !canExecuteLlmCall(llmExecutor, wait.provider, operationId)
  )
    return { resumed: false };

  const answer = await signal({
    actorId: userId,
    kind: {
      case: 'clientReady',
      value: { callId: wait.callId, llmExecutorJson: JSON.stringify(llmExecutor) },
    },
    signalId: `client:${wait.callId}`,
    turnId: operationId,
  });
  if (answer?.status !== SignalStatus.ACCEPTED) return { resumed: false };
  // For its children, and for messages that want to join it.
  await noteFollowUpSettings(db, operationId, { llmExecutor });
  return {
    assistantMessageId: wait.assistantMessageId,
    resumed: true,
    topicId: operation.topicId ?? undefined,
  };
}
