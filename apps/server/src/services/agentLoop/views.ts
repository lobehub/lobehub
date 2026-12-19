import { loopContextSchema, type LoopViewSnapshot, loopViewSnapshotSchema } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { assertOperationVisibleToCaller } from '@/server/routers/lambda/_helpers/operationReadGuard';
import {
  assertCanControlOperation,
  assertCanUseAgentRunConversation,
} from '@/server/routers/lambda/aiAgent/guards';

import { loadActions, projectAction } from './actionState';
import { viewService } from './delivery';
import { type LockedTurn, revoked, type Scope } from './state';
import { assertStillAuthorized } from './transaction';

/** Membership is checked for the caller and the owner of the operation.
 * A workspace observer does not inherit access to private runtime material. */
export async function authorizeProjection(turn: LockedTurn, caller: Scope, write = false) {
  const { row, db } = turn;
  // Visitor operations use the share entry point. The creator and workspace
  // members have no implicit right to observe or control a visitor's run.
  if (turn.state.agentShare) revoked();
  if ((caller.workspaceId ?? null) !== row.workspaceId) revoked();
  const input = { db, operationId: row.id, userId: caller.userId, workspaceId: caller.workspaceId };
  if (write) await assertCanControlOperation({ ...input, requireKnownOperation: true });
  else await assertOperationVisibleToCaller(input);
  await assertCanUseAgentRunConversation({ ...input, topicId: row.topicId });
  await assertStillAuthorized(turn);
  return row.userId === caller.userId ? 'owner' : 'workspace';
}

function context(raw?: string) {
  if (!raw) return;
  try {
    return loopContextSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return;
  }
}

export async function snapshot(
  turn: LockedTurn,
  deployment: LoopDeployment,
  caller: Scope,
): Promise<LoopViewSnapshot> {
  const scope = await authorizeProjection(turn, caller);
  const { row, state, db } = turn;
  const pendingActions =
    scope === 'owner' ? (await loadActions(turn, true)).map(projectAction) : [];
  const base: LoopViewSnapshot = {
    operationId: row.id,
    turnId: row.id,
    epoch: state.epoch,
    generation: state.generation,
    scope,
    viewSeq: 0,
    historyRev: state.historyRev,
    messageId: state.assistantMessageId,
    text: '',
    status: state.phase === 'committed' ? row.status : state.phase,
    pendingActions,
    ...(scope === 'owner' && { context: context(state.contextJson), attemptId: state.attemptId }),
  };
  if (state.phase === 'committed') {
    if (row.topicId) {
      const [tail] = await db
        .select({ content: messages.content, id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.id, state.tailMessageId ?? state.assistantMessageId),
            eq(messages.topicId, row.topicId),
            eq(messages.role, 'assistant'),
            notTrashed(messages.isDeleted),
          ),
        );
      if (tail) {
        base.text = tail.content ?? '';
        base.messageId = tail.id;
      }
    }
    return loopViewSnapshotSchema.parse(base);
  }
  const live = await viewService(deployment)
    .getSnapshot({
      operationId: row.id,
      userId: caller.userId,
      workspaceId: row.workspaceId ?? '',
      scope,
      epoch: BigInt(state.epoch),
      generation: BigInt(state.generation),
      historyRev: BigInt(state.historyRev),
    })
    .catch(() => undefined);
  if (
    live &&
    !live.invalidated &&
    live.operationId === row.id &&
    live.scope === scope &&
    live.epoch === BigInt(state.epoch) &&
    live.generation === BigInt(state.generation) &&
    live.historyRev === BigInt(state.historyRev) &&
    live.viewSeq <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    base.viewSeq = Number(live.viewSeq);
    base.text = live.text;
    base.status = live.status || base.status;
    if (live.messageId) base.messageId = live.messageId;
    if (scope === 'owner') {
      base.attemptId = live.attemptId || base.attemptId;
      base.context = context(live.contextJson) ?? base.context;
    }
  }
  return loopViewSnapshotSchema.parse(base);
}
