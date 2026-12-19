import { create, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { resolveHistoryCount } from '@lobechat/mecha';
import { type AgentTurnHead, type ModelUsage, ModelUsageSchema } from '@lobechat/types';
import { and, eq, isNull } from 'drizzle-orm';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { TopicModel } from '@/database/models/topic';
import { agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type AcquireRequest,
  AcquireResponseSchema,
  type CommitRequest,
  CommitResponseSchema,
  type ModelResult,
  ModelResultSchema,
  type StreamModelRequest,
  StreamModelRequestSchema,
  type TokenUsage,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { attemptIdFor, finalEventId, type LoopState, loopState, sha256 } from './state';

export const abandonmentMs = 60 * 60 * 1000;

type LockedTurn = {
  db: LobeChatDatabase;
  row: AgentTurnHead;
  state: LoopState;
};

function invalid(): never {
  throw new ConnectError('Invalid turn request', Code.InvalidArgument);
}

function fenced(): never {
  throw new ConnectError('Stale turn owner or revision', Code.FailedPrecondition);
}

function parseUsage(raw?: TokenUsage): ModelUsage | undefined {
  if (!raw) return;
  let usage: ModelUsage;
  try {
    usage = ModelUsageSchema.parse(raw.usageJson ? JSON.parse(raw.usageJson) : {});
  } catch {
    invalid();
  }
  for (const [name, value] of [
    ['totalInputTokens', raw.inputTokens],
    ['totalOutputTokens', raw.outputTokens],
    ['totalTokens', raw.totalTokens],
  ] as const) {
    if (value === undefined) continue;
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
    usage[name] = Number(value);
  }
  return usage;
}

/** The worker receives the selected spine only, never sibling regenerations. */
async function loadSpine({ db, row, state }: LockedTurn) {
  const head = row.appContext?.sourceMessageId;
  if (!row.topicId || !head) fenced();
  const rows = await db
    .select({
      content: messages.content,
      id: messages.id,
      parentId: messages.parentId,
      role: messages.role,
    })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, row.topicId),
        eq(messages.userId, row.userId),
        isNull(messages.workspaceId),
        isNull(messages.threadId),
      ),
    );
  const byId = new Map(rows.map((message) => [message.id, message]));
  let current = byId.get(head);
  if (current?.role !== 'user') fenced();
  const history: { content: string; role: string }[] = [];
  const limit = Math.max(1, resolveHistoryCount(state.historyCount) ?? Infinity);
  while (current && history.length < limit) {
    if (current.role !== 'user' && current.role !== 'assistant') fenced();
    history.push({ content: current.content ?? '', role: current.role });
    byId.delete(current.id);
    if (!current.parentId) break;
    current = byId.get(current.parentId);
    // Fail closed if the branch is cyclic or leaves this user's topic.
    if (!current) fenced();
  }
  return history.reverse();
}

async function writeState({ db, row }: LockedTurn, state: LoopState) {
  await db
    .update(agentOperations)
    .set({ metadata: { ...row.metadata, loop: state }, updatedAt: new Date() })
    .where(eq(agentOperations.id, row.id));
}

async function writeOutcome(
  { db, row, state }: LockedTurn,
  result: ModelResult,
  receipt: { commitDigest: string; commitId: string },
) {
  const usage = parseUsage(result.usage);
  const stopped = state.stopRequested;
  const failed =
    !stopped && (!!result.errorMessage || ['error', 'interrupted'].includes(result.finishReason));
  const status = stopped ? 'interrupted' : failed ? 'error' : 'done';
  const error = failed
    ? {
        message:
          result.finishReason === 'interrupted'
            ? 'Model execution was interrupted.'
            : 'Model request failed.',
        type: 'ServerAgentRuntimeError',
      }
    : null;
  const now = new Date();
  const finished: LoopState = {
    ...state,
    ...receipt,
    attemptId: result.attemptId,
    finishReason: stopped ? 'stopped' : result.finishReason,
    needsReconciliation:
      (result.finishReason === 'interrupted' || (!!stopped && !usage)) &&
      state.phase === 'dispatched',
    phase: 'committed',
    systemRole: undefined,
  };

  // Deleted conversations stay deleted. No message ID supplied by the worker
  // is ever used for a write, even on retries or after a user edits history.
  if (row.topicId && row.appContext?.sourceMessageId) {
    await db
      .update(messages)
      .set({
        content: result.outputText,
        error,
        reasoning: result.reasoning ? { content: result.reasoning } : null,
        updatedAt: now,
        usage,
      })
      .where(
        and(
          eq(messages.id, state.assistantMessageId),
          eq(messages.role, 'assistant'),
          eq(messages.topicId, row.topicId),
          eq(messages.userId, row.userId),
          eq(messages.parentId, row.appContext.sourceMessageId),
          isNull(messages.workspaceId),
        ),
      );
    await new TopicModel(db, row.userId).settleRunningOperation(
      row.topicId,
      row.id,
      stopped ? 'active' : 'unread',
    );
  }
  await db
    .update(agentOperations)
    .set({
      completedAt: now,
      completionReason: status,
      error,
      llmCalls: state.phase === 'dispatched' ? 1 : 0,
      metadata: { ...row.metadata, loop: finished },
      processingTimeMs: Math.min(
        2_147_483_647,
        Math.max(0, now.getTime() - (row.startedAt ?? row.createdAt).getTime()),
      ),
      status,
      stepCount: state.phase === 'dispatched' ? 1 : 0,
      totalCost: usage?.cost,
      totalInputTokens: usage?.totalInputTokens,
      totalOutputTokens: usage?.totalOutputTokens,
      totalTokens: usage?.totalTokens,
      updatedAt: now,
      usage: usage && { ...usage },
    })
    .where(eq(agentOperations.id, row.id));
}

/** One lock per operation. No network call to a model holds a transaction. */
export class TurnStore {
  constructor(
    private db: LobeChatDatabase,
    private deployment: LoopDeployment,
  ) {}

  private locked<T>(turnId: string, callback: (turn: LockedTurn) => Promise<T>) {
    if (!turnId || turnId.length > 256) invalid();
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          agentId: agentOperations.agentId,
          appContext: agentOperations.appContext,
          createdAt: agentOperations.createdAt,
          id: agentOperations.id,
          metadata: agentOperations.metadata,
          model: agentOperations.model,
          processingTimeMs: agentOperations.processingTimeMs,
          provider: agentOperations.provider,
          startedAt: agentOperations.startedAt,
          status: agentOperations.status,
          topicId: agentOperations.topicId,
          updatedAt: agentOperations.updatedAt,
          userId: agentOperations.userId,
        })
        .from(agentOperations)
        .where(and(eq(agentOperations.id, turnId), isNull(agentOperations.workspaceId)))
        .for('update');
      const state = row && loopState(row, this.deployment.LOOP_DEPLOYMENT_ID);
      if (!state) throw new ConnectError('Turn not found', Code.NotFound);
      return callback({ db: tx as unknown as LobeChatDatabase, row, state });
    });
  }

  /** Serialize Stop with both the dispatch fence and the worker's commit.
   * A pre-dispatch stop settles here. A dispatched attempt must supply its
   * partial result and usage (or be reconciled on expiry). */
  async stop(turnId: string, userId: string, topicId?: string) {
    const claimId = await this.locked(turnId, async (turn) => {
      const { row, state } = turn;
      if (row.userId !== userId || (topicId && row.topicId !== topicId)) fenced();
      if (state.phase === 'committed') return;
      const stopped = { ...state, stopRequested: true };
      if (state.phase === 'dispatched') {
        if (!state.claimId) fenced();
        if (!state.stopRequested) await writeState(turn, stopped);
        return state.claimId;
      }
      const result = create(ModelResultSchema, {
        attemptId: state.claimId ? attemptIdFor(state.claimId) : undefined,
        finishReason: 'stopped',
      });
      await writeOutcome({ ...turn, state: stopped }, result, {
        commitDigest: sha256(toBinary(ModelResultSchema, result)),
        commitId: 'stop-before-dispatch',
      });
    });
    if (!claimId) await this.settle(turnId);
    return claimId;
  }

  async acquire(request: AcquireRequest) {
    const { claimId, generation, turnId, workerId } = request;
    if (!claimId || !workerId || claimId.length > 128 || workerId.length > 128) invalid();
    if (generation !== 1n) fenced();
    return this.locked(turnId, async (turn) => {
      const { row, state } = turn;
      if (state.phase === 'committed')
        return create(AcquireResponseSchema, { settled: true, turnId });
      if (row.status !== 'idle' || !row.topicId || !row.agentId || !row.model || !row.provider)
        fenced();
      if (
        state.phase === 'dispatched' ||
        (state.phase === 'claimed' && (state.claimId !== claimId || state.workerId !== workerId))
      )
        fenced();

      const input = create(StreamModelRequestSchema, {
        attemptId: attemptIdFor(claimId),
        epoch: 1n,
        messages: await loadSpine(turn),
        model: row.model,
        provider: row.provider,
        systemRole: state.systemRole,
        turnId,
      });
      const inputDigest = sha256(toBinary(StreamModelRequestSchema, input));
      if (state.inputDigest && state.inputDigest !== inputDigest) fenced();
      if (state.phase === 'queued')
        await writeState(turn, {
          ...state,
          claimId,
          inputDigest,
          phase: 'claimed',
          workerId,
        });
      return create(AcquireResponseSchema, {
        acceptedSeq: 1n,
        agentId: row.agentId,
        assistantMessageId: state.assistantMessageId,
        epoch: 1n,
        historyRev: 1n,
        messages: input.messages,
        model: row.model,
        operationId: row.id,
        provider: row.provider,
        systemRole: state.systemRole,
        topicId: row.topicId,
        turnId,
        userId: row.userId,
        userMessageId: row.appContext?.sourceMessageId,
      });
    });
  }

  /** Persist the attempt fence before opening a billable provider request. */
  async dispatch(input: StreamModelRequest) {
    return this.locked(input.turnId, async (turn) => {
      const { row, state } = turn;
      if (state.phase === 'dispatched' || state.phase === 'committed') {
        throw new ConnectError('Attempt already dispatched', Code.AlreadyExists);
      }
      if (
        state.phase !== 'claimed' ||
        row.status !== 'idle' ||
        !row.topicId ||
        !row.agentId ||
        state.inputDigest !== sha256(toBinary(StreamModelRequestSchema, input))
      )
        fenced();
      await writeState(turn, { ...state, attemptId: input.attemptId, phase: 'dispatched' });
      return {
        agentId: row.agentId,
        modelDeployment: state.modelDeployment,
        operationId: row.id,
        topicId: row.topicId,
        userId: row.userId,
      };
    });
  }

  async commit(request: CommitRequest) {
    const { commitId, delta, epoch, historyRev, seenSeq, turnId } = request;
    if (!commitId || commitId.length > 256 || delta.case !== 'result') invalid();
    const result = delta.value;
    const commitDigest = sha256(toBinary(ModelResultSchema, result));
    if (commitDigest !== Buffer.from(request.digest).toString('hex')) invalid();
    if (epoch !== 1n || historyRev !== 1n || seenSeq !== 1n) fenced();
    await this.locked(turnId, async (turn) => {
      const { row, state } = turn;
      if (state.phase === 'committed') {
        // A worker can already have announced start when a pre-dispatch
        // stop wins. Acknowledge its fenced interruption without a write.
        if (
          state.commitId === 'stop-before-dispatch' &&
          state.claimId &&
          result.attemptId === attemptIdFor(state.claimId) &&
          result.finishReason === 'interrupted' &&
          !result.outputText &&
          !result.usage &&
          !result.reasoning
        )
          return;
        if (state.commitId !== commitId || state.commitDigest !== commitDigest) fenced();
        return;
      }
      if (
        row.status !== 'idle' ||
        !state.claimId ||
        result.attemptId !== attemptIdFor(state.claimId)
      )
        fenced();
      // The worker journals its attempt before transport. After a crash its
      // interruption can arrive even if the model adapter saw no request.
      if (
        state.phase !== 'dispatched' &&
        !(
          state.phase === 'claimed' &&
          result.finishReason === 'interrupted' &&
          result.errorMessage &&
          !result.outputText &&
          !result.reasoning &&
          !result.usage
        )
      )
        fenced();
      await writeOutcome(turn, result, { commitDigest, commitId });
    });
    await this.settle(turnId);
    return create(CommitResponseSchema, {
      committedRevision: 2n,
      finalEventId: finalEventId(turnId),
    });
  }

  /** Both business operations are idempotent by operation ID. On failure the
   * outbox remains pending, so a lost worker receipt cannot strand a hold. */
  async settle(turnId: string) {
    await this.locked(turnId, async (turn) => {
      const { row, state } = turn;
      if (!state.pending || state.phase !== 'committed') return;
      await releaseAgentRunSlot(row.userId, row.id);
      await settleAgentRunFee({
        durationMs: row.processingTimeMs ?? undefined,
        operationId: row.id,
        reason: row.status,
        userId: row.userId,
      });
      await writeState(turn, { ...state, pending: false });
    });
  }

  async expire(turnId: string) {
    await this.locked(turnId, async (turn) => {
      const { row, state } = turn;
      if (state.phase === 'committed' || row.updatedAt.getTime() > Date.now() - abandonmentMs)
        return;
      const result = create(ModelResultSchema, {
        attemptId: state.attemptId,
        errorMessage: 'Turn expired',
        finishReason: 'interrupted',
      });
      await writeOutcome(turn, result, {
        commitDigest: sha256(toBinary(ModelResultSchema, result)),
        commitId: 'expired',
      });
    });
    await this.settle(turnId);
  }
}
