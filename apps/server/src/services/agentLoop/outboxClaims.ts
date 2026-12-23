import { LOADING_FLAT } from '@lobechat/const';
import { and, eq, lt, sql } from 'drizzle-orm';

import { closeTurnReviews } from '@/database/models/agentTurn/approvals';
import { type AgentOperationError, agentOperations as op, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead, writeBranch } from '@/database/utils/loopBranch';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { abortOperationCards } from '../agentRuntime/abortOperationCards';
import { finishChildThread } from './childThread';
import { enqueue, startTurn } from './delivery';
import { bindRuntime } from './execution';
import { UnrecoverableLaunchError } from './planProjection';
import { type LoopState, loopState, operationLink } from './state';
import { decisionPage, deliverDecision, pendingDecisions } from './successor';
import { lockBranch } from './transaction';
import { abandonedError } from './turnFailure';

const size = 24;
type Cursor = { at: string; id: string };
const cursors = new WeakMap<LobeChatDatabase, Cursor>();
const waitingCursors = new WeakMap<LobeChatDatabase, Cursor>();

// Prefer the running/created_at partial index. updated_at is a filter,
// never permission to restart a paid request or revoke a live lease.
export function pendingOperations(
  db: LobeChatDatabase,
  deploymentId: string,
  after?: Cursor,
  waiting = false,
) {
  return db
    .select({
      id: op.id,
      cursorAt: sql<string>`${op.createdAt}::text`,
      metadata: op.metadata,
      status: op.status,
    })
    .from(op)
    .where(
      and(
        waiting
          ? sql`${op.status} in ('waiting_for_human','waiting_for_client','waiting_for_async_tool')`
          : sql`${op.status}='running'`,
        sql`left(${op.id},6)='op_go_'`,
        lt(op.createdAt, new Date(Date.now() - 30000)),
        sql`${op.metadata}->'loop'->>'deploymentId'=${deploymentId}`,
        sql`(coalesce(${op.metadata}->'loop'->>'epoch','')='' or ${op.updatedAt}<now()-interval '150 seconds')`,
        after && sql`(${op.createdAt},${op.id})>(${after.at}::timestamptz,${after.id})`,
      ),
    )
    .orderBy(op.createdAt, op.id)
    .limit(size);
}

async function markMissing(
  db: LobeChatDatabase,
  config: LoopDeployment,
  id: string,
  reason: 'missing' | 'unrecoverable' | 'rejected',
) {
  await db.transaction(async (tx) => {
    const inner = tx as unknown as LobeChatDatabase;
    await lockBranch(inner, id);
    const [row] = await inner.select().from(op).where(eq(op.id, id)).for('update');
    const state = row && loopState(row, config.LOOP_DEPLOYMENT_ID);
    if (!state || !(row.status === 'running' || row.status.startsWith('waiting_for_'))) return;
    const current = await bindRuntime(inner, config).dispatch.inspect({ turnId: id });
    if (reason === 'rejected') {
      if (!current.found || current.phase !== 'rejected') return;
    } else if (current.found || Boolean(state.epoch) !== (reason === 'missing')) return;
    const now = new Date();
    const error = abandonedError('execution_state_' + reason);
    const closed: LoopState = {
      ...state,
      commitId: 'execution-missing',
      finishReason: 'interrupted',
      phase: 'committed',
    };
    // A lost execution namespace has no sealed worker to release the slot and
    // fee, or to report the end. Register durable retries before finishing.
    // Their consumers never act on an uncommitted terminal transition.
    for (const kind of ['settle', 'hook', 'cancel-children', 'final', 'retire'] as const)
      await enqueue(inner, id, closed, kind);
    if (state.child) await enqueue(inner, id, closed, 'child-complete');
    const processingTimeMs = Math.max(
      0,
      Math.min(2147483647, row.updatedAt.getTime() - (row.startedAt ?? row.createdAt).getTime()),
    );
    await inner
      .update(op)
      .set({
        processingTimeMs,
        status: 'error',
        completionReason: 'error',
        error: error as AgentOperationError,
        completedAt: now,
        updatedAt: now,
        metadata: {
          ...row.metadata,
          loop: operationLink(closed),
        },
      })
      .where(eq(op.id, id));
    // The tool records may be gone. The approvals and cards they asked for are
    // permanent rows, and nobody is left to act on an answer.
    await closeTurnReviews(inner, id);
    if (state.child)
      await finishChildThread({ db: inner, row, state }, 'error', now, row.model, {
        totalLlmCalls: row.llmCalls ?? 0,
        totalToolCalls: row.toolCalls ?? 0,
        totalTokens: row.totalTokens ?? 0,
        totalCost: row.totalCost ?? 0,
      });
    if (row.topicId) {
      await abortOperationCards(inner, {
        operationId: id,
        topicId: row.topicId,
        userId: row.userId,
        workspaceId: row.workspaceId ?? undefined,
      });
      await inner
        .update(messages)
        .set({ content: '', error, updatedAt: now })
        .where(
          and(
            eq(messages.topicId, row.topicId),
            eq(messages.role, 'assistant'),
            eq(messages.content, LOADING_FLAT),
            sql`${messages.metadata}->>'operationId'=${id}`,
          ),
        );
      const branch = await branchHead(inner, row, row.topicId, row.threadId, true);
      if (branch?.activeTurnId === id && branch.id === state.branchId) {
        await writeBranch(inner, row, row.topicId, row.threadId, branch, {
          ...branch,
          activeTurnId: null,
          historyRev: branch.historyRev + 1,
        });
        if (!row.threadId) {
          const { TopicModel } = await import('@/database/models/topic');
          await new TopicModel(
            inner,
            row.userId,
            row.workspaceId ?? undefined,
          ).settleRunningOperation(row.topicId, id, 'unread');
        }
      }
    }
    console.error('[AgentLoop] Cannot safely resume execution', {
      turnId: id,
      epoch: state.epoch,
      reason,
    });
  });
}

const decisionCursors = new WeakMap<LobeChatDatabase, Cursor & { deploymentId: string }>();
export async function repairDecisions(db: LobeChatDatabase, config: LoopDeployment) {
  const deploymentId = config.LOOP_DEPLOYMENT_ID;
  const after = decisionCursors.get(db);
  const rows = await decisionPage(
    db,
    deploymentId,
    after?.deploymentId === deploymentId ? after : undefined,
  );
  for (const row of rows) {
    try {
      await deliverDecision(db, config, row.id);
    } catch {
      console.warn('[AgentLoop] Approval notification deferred', { resolutionId: row.id });
    }
  }
  const last = rows.at(-1);
  if (rows.length === 32 && last)
    decisionCursors.set(db, { deploymentId, id: last.id, at: last.cursorAt });
  else decisionCursors.delete(db);
  return rows.length === 32;
}

export async function reconcileStarts(
  db: LobeChatDatabase,
  config: LoopDeployment,
  waiting = false,
) {
  const positions = waiting ? waitingCursors : cursors;
  const { dispatch } = bindRuntime(db, config);
  const page = await pendingOperations(db, config.LOOP_DEPLOYMENT_ID, positions.get(db), waiting);
  for (const row of page) {
    try {
      const state = loopState(row, config.LOOP_DEPLOYMENT_ID);
      if (!state) continue;
      const runtime = await dispatch.inspect({ turnId: row.id });
      if (runtime.found) {
        if (runtime.phase === 'rejected') await markMissing(db, config, row.id, 'rejected');
        else if (!waiting && runtime.phase === 'parked') {
          // PG may have committed an approval before a host lost its reply.
          // Replay only authenticated decisions. Wake cannot bypass seenSeq.
          for (const item of await pendingDecisions(db, row.id))
            await deliverDecision(db, config, item.id);
          await dispatch.wake({
            turnId: row.id,
            generation: runtime.generation,
            acceptedSeq: runtime.acceptedSeq,
            eventId: 'resume:' + row.id,
            kind: 'decision',
          });
        }
        continue;
      }
      if (state.epoch) await markMissing(db, config, row.id, 'missing');
      else if (waiting) await markMissing(db, config, row.id, 'unrecoverable');
      else
        try {
          await startTurn(db, config, row.id);
        } catch (error) {
          if (!(error instanceof UnrecoverableLaunchError)) throw error;
          await markMissing(db, config, row.id, 'unrecoverable');
        }
    } catch {
      console.warn('[AgentLoop] Reconciliation deferred', { turnId: row.id });
    }
  }
  if (page.length === size) {
    positions.set(db, { at: page.at(-1)!.cursorAt, id: page.at(-1)!.id });
    return true;
  }
  positions.delete(db);
  return false;
}
