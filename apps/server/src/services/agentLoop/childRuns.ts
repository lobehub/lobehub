import { Code, ConnectError } from '@connectrpc/connect';
import { RequestTrigger } from '@lobechat/types';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { agentOperations, messages, threads } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { extractTextFromMessage } from '../agentRuntime/CompletionLifecycle/messageContent';
import { queueSubAgentSteer } from '../aiAgent/steerQueue/subAgent';
import type { InternalExecAgentParams } from '../aiAgent/types';
import { makeReceipt, record } from './actions';
import { decisionOwner, lockAction } from './actionState';
import { limitNote } from './childLimits';
import { childInvocation, InvalidChildArguments, sameScope } from './childPolicy';
import type { ChildSource } from './childTypes';
import { isTransientDatabaseError } from './databaseError';
import { childCancelPrefix, childStartPrefix } from './delivery';
import { readTool } from './execution/toolRequests';
import { childInstructionWritten } from './followUps';
import { hostCommandId, hostTurnId } from './identity';
import { stopTurn } from './inbox';
import { fenced, type LockedTurn, revoked, type Scope, sha256 } from './state';
import { assertStillAuthorized, readTurn, withLockedTurn } from './transaction';

type Execute = (scope: Scope, params: InternalExecAgentParams) => Promise<{ operationId: string }>;

async function childOf(db: LobeChatDatabase, parent: LockedTurn, id: string) {
  const [child] = await db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.parentOperationId, parent.row.id),
        eq(agentOperations.userId, parent.row.userId),
        sql`${agentOperations.metadata}->'loop'->'child'->>'actionId'=${id}`,
        sql`${agentOperations.metadata}->'loop'->>'deploymentId'=${parent.state.deploymentId}`,
      ),
    )
    .limit(1);
  return child;
}

async function complete(
  parent: LockedTurn,
  source: Omit<ChildSource, 'turnId'>,
  status: 'completed' | 'failed' | 'cancelled',
  content: string,
  operationId?: string,
  threadId?: string | null,
) {
  const action = await lockAction(parent, source.sourceId);
  if (action.dispatchId !== source.dispatchId || action.executor !== 'child') revoked();
  if (action.status !== 'claimed' || !action.dispatchedAt) return;
  const result = JSON.stringify({
    success: status === 'completed',
    content,
    subAgentId: threadId ?? source.sourceId,
    operationId,
  });
  await record(
    parent,
    action,
    makeReceipt(
      action.id,
      action.dispatchId,
      'child:' + action.dispatchId,
      status,
      result,
      action.dispatchedAt.getTime(),
      Date.now(),
    ),
  );
}

export async function launchChild(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  parentId: string,
  eventId: string,
  exec: Execute,
) {
  if (!eventId.startsWith(childStartPrefix)) fenced();
  const actionId = eventId.slice(childStartPrefix.length);
  const parent = await readTurn(db, deployment, parentId);
  const action = await lockAction(parent, actionId);
  if (action.status !== 'claimed' || (await childOf(db, parent, actionId))) return;
  const source: Omit<ChildSource, 'turnId'> = {
    kind: 'child',
    sourceId: actionId,
    parentTurn: parentId,
    dispatchId: action.dispatchId,
  };
  try {
    const { args, target, maxRuns, deadlineMs, topicId, selector } = await childInvocation(
      db,
      deployment,
      source,
    );
    let threadId: string | undefined;
    if (args.subAgentId) {
      const prior = await resolvePriorChild(db, deployment, parent, args.subAgentId);
      if (prior.row.agentId !== target) revoked();
      if (!prior.row.threadId) revoked();
      threadId = prior.row.threadId;
      const entryId = 'child-steer:' + sha256(JSON.stringify([parentId, actionId]));
      // The child's final read can win the race with the parent's receipt.
      // A retried launch must not start a continuation with the same prompt.
      if (prior.state.phase === 'committed' && (await childInstructionWritten(prior, entryId))) {
        await withLockedTurn(db, deployment, parentId, (turn) =>
          complete(
            turn,
            source,
            'completed',
            'The child received the instruction.',
            prior.row.id,
            threadId,
          ),
        );
        return;
      }
      if (prior.state.phase !== 'committed') {
        if (prior.state.stopRequested) fenced();
        const result = await queueSubAgentSteer(
          { db, userId: parent.row.userId, workspaceId: parent.row.workspaceId ?? undefined },
          {
            agentId: target,
            id: entryId,
            instruction: args.instruction,
            operationId: prior.row.id,
            threadId,
            topicId,
          },
        );
        if (result.queued) {
          await withLockedTurn(db, deployment, parentId, (turn) =>
            complete(
              turn,
              source,
              'completed',
              'The instruction was queued for the running child.',
              prior.row.id,
              threadId,
            ),
          );
          return;
        }
        if (result.reason !== 'ended')
          throw new ConnectError('Child instruction queue unavailable', Code.Unavailable);
      }
    }
    await exec(parent.row, {
      ...selector,
      agentId: target,
      appContext: { isSubAgent: true, isolationThread: true, topicId, threadId },
      loopSource: {
        ...source,
        turnId: hostTurnId(parent.row, hostCommandId(source, target)),
      },
      parentOperationId: parentId,
      prompt: args.instruction,
      title: args.description,
      trigger: parent.state.trigger ?? RequestTrigger.Chat,
      maxSteps: maxRuns,
      timeLimitMs: deadlineMs - Date.now(),
    });
  } catch (error) {
    // A lost admission acknowledgement is not a failed child. Its own outbox
    // will deliver the authoritative terminal receipt.
    if (await childOf(db, parent, actionId)) return;
    if (
      isTransientDatabaseError(error) ||
      (error instanceof ConnectError &&
        [Code.Unavailable, Code.DeadlineExceeded].includes(error.code))
    )
      throw error;
    await withLockedTurn(db, deployment, parentId, (turn) =>
      complete(
        turn,
        source,
        'failed',
        error instanceof InvalidChildArguments
          ? error.message
          : 'The child could not be admitted with the current permissions, depth, or budget.',
      ),
    );
  }
}

export async function deliverChild(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
) {
  const turn = await readTurn(db, deployment, turnId);
  const { row, state } = turn;
  const child = state.child;
  if (!child || state.phase !== 'committed') fenced();
  const source: Omit<ChildSource, 'turnId'> = {
    kind: 'child',
    sourceId: child.actionId,
    dispatchId: child.dispatchId,
    parentTurn: child.parentTurn,
  };
  await withLockedTurn(db, deployment, child.parentTurn, async (parent) => {
    if (!sameScope(parent.row, row)) revoked();
    const linked = await childOf(parent.db, parent, child.actionId);
    if (linked?.id !== row.id) revoked();
    const current = await readTool(parent.db, parent.row.id, child.actionId);
    if (current?.ownerTurn !== parent.row.id) return;
    try {
      await assertStillAuthorized(parent);
      await assertStillAuthorized({ ...turn, db: parent.db });
    } catch (error) {
      if (!(error instanceof ConnectError) || error.code !== Code.PermissionDenied) throw error;
      return complete(
        parent,
        source,
        'failed',
        'The child result is no longer authorized.',
        row.id,
      );
    }
    if (row.status !== 'done' || !row.topicId)
      return complete(
        parent,
        source,
        row.status === 'interrupted' ? 'cancelled' : 'failed',
        'The child stopped without a final answer.',
        row.id,
      );
    const [answer] = await parent.db
      .select({
        content: messages.content,
        createdAt: messages.createdAt,
        iterationNo: sql<number>`coalesce((${messages.metadata}->'loopLink'->>'iterationNo')::int,1)`,
        maxSteps: agentOperations.maxSteps,
        metadata: messages.metadata,
      })
      .from(messages)
      .innerJoin(agentOperations, eq(agentOperations.id, row.id))
      .where(
        and(
          eq(messages.id, state.tailMessageId ?? state.assistantMessageId),
          eq(messages.topicId, row.topicId),
          eq(messages.role, 'assistant'),
        ),
      );
    if (!answer)
      return complete(parent, source, 'failed', 'The child answer is unavailable.', row.id);
    const text = extractTextFromMessage(answer) ?? '';
    return complete(
      parent,
      source,
      'completed',
      (text.length > 65536 ? text.slice(0, 65536) + '\n[Child answer truncated.]' : text) +
        limitNote(current, { ...answer, answeredAt: answer.createdAt }),
      row.id,
      row.threadId,
    );
  });
}

/** Continuations and cancellation address only a sibling of this direct
 * parent, including a previous turn on the same authenticated branch. */
async function resolvePriorChild(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  parent: LockedTurn,
  actionId: string,
) {
  const [linked] = await db
    .select({ operationId: sql<string>`${threads.metadata}->>'operationId'` })
    .from(threads)
    .where(
      and(
        eq(threads.id, actionId),
        eq(threads.topicId, parent.row.topicId!),
        eq(threads.userId, parent.row.userId),
      ),
    );
  if (linked?.operationId) {
    const existing = await readTurn(db, deployment, linked.operationId);
    if (!existing.state.child || existing.row.threadId !== actionId) revoked();
    actionId = existing.state.child.actionId;
  }
  const owner = await decisionOwner(db, actionId).catch((error) => {
    if (error instanceof ConnectError && error.code === Code.NotFound) revoked();
    throw error;
  });
  const original = owner === parent.row.id ? parent : await readTurn(db, deployment, owner);
  if (
    !sameScope(parent.row, original.row) ||
    parent.state.branchId !== original.state.branchId ||
    parent.row.agentId !== original.row.agentId
  )
    revoked();
  const child = await childOf(db, original, actionId);
  if (!child) revoked();
  const turn = await readTurn(db, deployment, child.id);
  if (!sameScope(parent.row, turn.row)) revoked();
  await assertStillAuthorized(turn);
  return turn;
}

export async function cancelNamedChild(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  parent: LockedTurn,
  actionId: string,
) {
  const child = await resolvePriorChild(db, deployment, parent, actionId);
  await cancelChild(db, deployment, child.row.id, parent.row.userId);
}

const cancelChild = (
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  id: string,
  userId: string,
) =>
  stopTurn(db, deployment, id, userId, 'cancel-child:' + id, (child) => {
    if (child.row.userId !== userId) revoked();
  });

export async function cancelChildren(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  parentId: string,
) {
  const parent = await readTurn(db, deployment, parentId);
  const children = await db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.parentOperationId, parentId),
        eq(agentOperations.userId, parent.row.userId),
        sql`${agentOperations.metadata}->'loop'->>'deploymentId'=${deployment.LOOP_DEPLOYMENT_ID}`,
        inArray(agentOperations.status, [
          'idle',
          'running',
          'waiting_for_human',
          'waiting_for_client',
          'waiting_for_async_tool',
        ]),
      ),
    );
  // One child that cannot be reached must not leave its siblings running.
  const results = await Promise.allSettled(
    children.map((child) => cancelChild(db, deployment, child.id, parent.row.userId)),
  );
  // Always a retryable code: the caller acknowledges NotFound for good.
  if (results.some((result) => result.status === 'rejected'))
    throw new ConnectError('Child cancellation incomplete', Code.Unavailable);
}

export async function cancelExpiredChild(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  parentId: string,
  eventId: string,
) {
  if (!eventId.startsWith(childCancelPrefix)) fenced();
  const parent = await readTurn(db, deployment, parentId);
  const child = await childOf(db, parent, eventId.slice(childCancelPrefix.length));
  if (child) await cancelChild(db, deployment, child.id, parent.row.userId);
}
