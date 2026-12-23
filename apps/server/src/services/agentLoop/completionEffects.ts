import { RequestTrigger } from '@lobechat/types';
import { and, asc, desc, eq, or, sql } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import { type agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';

import { registerFileWorks } from '../agentRuntime/CompletionLifecycle/fileWorks';
import type { buildLifecycleEvent } from '../agentRuntime/CompletionLifecycle/lifecycleEvent';
import { extractTextFromMessage } from '../agentRuntime/CompletionLifecycle/messageContent';
import { scheduleOperationClassification } from '../agentRuntime/CompletionLifecycle/operationAnalysis';
import { recallUserOnCompletion } from '../agentRuntime/CompletionLifecycle/recall';
import { recordShareRunCompletion } from '../agentRuntime/CompletionLifecycle/shareRun';
import type { CompletionLifecycleDeps } from '../agentRuntime/CompletionLifecycle/types';
import { createVerifyMessage } from '../agentRuntime/CompletionLifecycle/verifyCard';
import { isSuccessLikeCompletionReason } from '../agentRuntime/completionReason';
import {
  instantiateVerifyPlanOnStart,
  releaseUndeliveredRound,
  scheduleVerifyOnCompletion,
  settleFailedRepair,
} from '../verify';
import type { LockedTurn } from './state';

type Event = ReturnType<typeof buildLifecycleEvent>['event'];

export type CompletedOperation = Pick<
  typeof agentOperations.$inferSelect,
  'cost' | 'parentOperationId' | 'usage'
> & { answerId?: string };

// Every step is a side record of a finished answer. One that fails must not
// hold back the others, or repeat the callbacks which were already delivered.
export async function step(turnId: string, name: string, work: () => unknown) {
  try {
    await work();
  } catch (error) {
    console.error('[AgentLoop] Completion effect failed', { name, turnId }, error);
  }
}

/** The final answer, or the last one a capped or failed turn left behind. */
export async function readAnswer({ db, row, state }: LockedTurn) {
  const tail = sql`${messages.id}=${state.tailMessageId ?? state.assistantMessageId}`;
  const [answer] = await db
    .select({ content: messages.content, id: messages.id, metadata: messages.metadata })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, row.topicId!),
        eq(messages.role, 'assistant'),
        or(tail, sql`${messages.metadata}->>'operationId'=${row.id}`),
        notTrashed(messages.isDeleted),
      ),
    )
    .orderBy(desc(tail), desc(messages.createdAt), desc(messages.id))
    .limit(1);
  return answer;
}

/** Everything the previous engine does for a finished run besides its callbacks. */
export async function runCompletionEffects(
  turn: LockedTurn,
  operation: CompletedOperation,
  reason: string,
  event: Event,
) {
  const { db, row, state } = turn;
  const turnId = row.id;
  const workspaceId = row.workspaceId ?? undefined;
  const visitor = state.agentShare;
  const includeShareVisitor = !!visitor || !!row.appContext?.channelBinding;
  const deps: CompletionLifecycleDeps = {
    agentOperationModel: new AgentOperationModel(db, row.userId, workspaceId),
    includeShareVisitor,
    messageModel: new MessageModel(db, row.userId, workspaceId, undefined, { includeShareVisitor }),
    serverDB: db,
    userId: row.userId,
    workspaceId,
  };
  const root = !visitor && !state.child && !operation.parentOperationId;
  // Background self-learning runs are never a turn the user is waiting for.
  const signal = !!row.metadata?.agentSignal;
  const answered = isSuccessLikeCompletionReason(reason);

  // Counted here because the callbacks before it may be redelivered.
  if (visitor)
    await step(turnId, 'share', () =>
      recordShareRunCompletion(
        { principal: { actor: { shareVisitor: visitor } } },
        reason,
        event,
        {},
        { parentOperationId: operation.parentOperationId, trigger: RequestTrigger.AgentShare },
      ),
    );
  if (answered && root)
    await step(turnId, 'recall', () =>
      recallUserOnCompletion(deps, turnId, event, { trigger: state.trigger, userId: row.userId }),
    );
  if (answered && root && !signal)
    await step(turnId, 'classification', () =>
      scheduleOperationClassification({
        agentId: row.agentId ?? undefined,
        db,
        operationId: turnId,
        topicId: row.topicId ?? undefined,
        userId: row.userId,
        workspaceId,
      }),
    );
  // A turn that stopped at a limit delivered too, and its task waits for the verdict.
  if (answered)
    await step(turnId, 'verify', async () => {
      await planVerification(db, { ...row, parentOperationId: operation.parentOperationId });
      if ((await createVerifyMessage(deps, turnId, operation.answerId, row.userId)) === null)
        return;
      await scheduleVerifyOnCompletion(
        db,
        row.userId,
        {
          deliverable: event.lastAssistantContent ?? '',
          goal: await readGoal(turn),
          operationId: turnId,
        },
        workspaceId,
      );
    });
  if (reason === 'error' || reason === 'interrupted')
    await step(turnId, 'repair', async () => {
      await settleFailedRepair(db, row.userId, turnId, workspaceId);
      await releaseUndeliveredRound(db, row.userId, turnId, workspaceId);
    });
  if (answered)
    await step(turnId, 'works', () =>
      registerFileWorks(deps, turnId, {
        cost: operation.cost ?? undefined,
        metadata: { assistantMessageId: operation.answerId },
        origin: {
          sourceMessageId: row.appContext?.sourceMessageId,
          topicId: row.topicId,
          userId: row.userId,
        },
        principal: { actor: { shareVisitor: visitor } },
        usage: operation.usage ?? undefined,
      }),
    );
}

/** A task's acceptance policy becomes the plan its delivery is judged against. */
export async function planVerification(
  db: LobeChatDatabase,
  operation: Pick<
    typeof agentOperations.$inferSelect,
    'id' | 'parentOperationId' | 'userId' | 'workspaceId'
  > & { taskId?: string | null },
) {
  if (!operation.taskId || operation.parentOperationId) return;
  await instantiateVerifyPlanOnStart(
    db,
    operation.userId,
    { operationId: operation.id, taskId: operation.taskId },
    operation.workspaceId ?? undefined,
  );
}

// The request the conversation started with, which a delivery is judged against.
async function readGoal({ db, row }: LockedTurn) {
  const [source] = await db
    .select({ content: messages.content, metadata: messages.metadata })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, row.topicId!),
        eq(messages.role, 'user'),
        sql`${messages.threadId} IS NOT DISTINCT FROM ${row.threadId}`,
        notTrashed(messages.isDeleted),
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id))
    .limit(1);
  return extractTextFromMessage(source) ?? '';
}
