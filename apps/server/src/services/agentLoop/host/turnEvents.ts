import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { AgentState } from '@lobechat/agent-runtime';
import { isHeterogeneousAgentModelId } from '@lobechat/const';
import { and, eq, notInArray, sql } from 'drizzle-orm';

import { acquireAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import type { RunningOperation } from '@/database/models/topic/types';
import { topicWriteTime } from '@/database/models/topic/writeTime';
import { agentOperations, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { Finished, Parked, TurnEvent } from '@/server/modules/AgentLoop/proto/host_pb';
import type { TurnScope } from '@/server/modules/AgentLoop/proto/input_pb';
import type { SignalRequest, SignalResponse } from '@/server/modules/AgentLoop/proto/signal_pb';
import {
  type AttachTraceRequest,
  AttachTraceRequestSchema,
} from '@/server/modules/AgentLoop/proto/turn_pb';
import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';
import { isSuccessLikeCompletionReason } from '@/server/services/agentRuntime/completionReason';
import { isForegroundOperationTrigger } from '@/server/services/agentRuntime/foregroundOperation';
import { signalRunMeter } from '@/server/services/agentRuntime/runMeterReport';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';
import { instantiateVerifyPlanOnStart } from '@/server/services/verify';
import {
  flushScheduledWork,
  holdUntilSettled,
  runWithScheduledWorkScope,
} from '@/server/utils/scheduleAfterResponse';

import { acceptedTurn } from '../start/launch';
import { keepApproval } from '../turn/approval';
import { announceHeldCalls, closeReviews, requestReviews } from './approvals';
import { reportChild } from './childResult';
import { endedStatuses, type HostOperation, isEnded, loadOperation } from './operation';
import type { RefreshServices } from './refresh';
import { returnSteers } from './steers';
import { announceStep } from './steps';
import { completionReason, includesVisitor, turnState } from './turnState';

/** What starts another turn. */
export interface FollowUps {
  /** Hands finished background sub-agents of the topic to their parent. */
  deliverBackgroundResults: (
    operation: HostOperation,
    params: { settledOperationId?: string; topicId: string },
  ) => Promise<void>;
  /** Starts the next message of the public queue. */
  startNext: (operation: HostOperation, scope: SteerQueueScope) => Promise<void>;
}

export interface EventServices extends RefreshServices {
  /** `TurnService.AttachTrace`. */
  attachTrace: (request: AttachTraceRequest) => Promise<unknown>;
  cancelTools: (parent: HostOperation, dispatchIds: string[]) => Promise<void>;
  db: LobeChatDatabase;
  followUps: FollowUps;
  /** `TurnService.Signal`. */
  signal: (request: SignalRequest) => Promise<SignalResponse>;
}

/** Longer than Go keeps sending an event that was handled. */
const keepMs = 7 * 24 * 60 * 60_000;
const leaseMs = 60_000;
/** Work of the previous engine that runs after the response gets this long. */
const settleMs = 10_000;

const endedKey = (turnId: string) => `ended:${turnId}`;

type Step = (name: string, work: () => Promise<unknown>) => Promise<void>;

/** Whether the turn counts toward its user's running turns, by `resolveRunSlotPolicy`. */
export const holdsSlot = (operation: HostOperation, scope: TurnScope) =>
  !operation.workspaceId &&
  !scope.visitor &&
  !operation.parentOperationId &&
  isForegroundOperationTrigger(operation.trigger) &&
  !isHeterogeneousAgentModelId(operation.model) &&
  !('heterogeneousRuntimeConfig' in (operation.metadata ?? {}));

/**
 * A client that sees a turn wait for its user takes the running mark off the
 * topic, since the answer started another operation on the previous engine.
 * Here the same turn goes on, so it shows itself again.
 */
const showRunning = async (db: LobeChatDatabase, operation: HostOperation) => {
  const { appContext, id, startedAt, threadId, topicId } = operation;
  const accepted = acceptedTurn(operation);
  if (!topicId || threadId || !accepted) return;
  const running: RunningOperation = {
    assistantMessageId: accepted.assistantMessageId,
    engine: 'go-v1',
    generation: accepted.generation,
    heteroType: null,
    operationId: id,
    scope: appContext?.scope ?? undefined,
    startedAt: startedAt?.toISOString(),
    turnId: id,
  };
  await db
    .update(topics)
    .set({
      metadata: sql`(${topics.metadata} - 'lastSettledOperationId')
        || ${JSON.stringify({ runningOperation: running })}::jsonb`,
      status: 'running',
      updatedAt: topicWriteTime(),
    })
    .where(
      and(
        eq(topics.id, topicId),
        // The turn still holds the conversation, so it has not ended meanwhile.
        sql`${topics.metadata} #>> '{loopBranch,activeTurnId}' = ${id}`,
        sql`coalesce(${topics.metadata} ->> 'runningOperation', '') = ''`,
      ),
    );
};

/**
 * Go stores the end of a turn together with its conversation. Once that is
 * deleted it only reports the end, and the row is ended here.
 */
async function endDetached(
  db: LobeChatDatabase,
  { id, threadId, topicId }: HostOperation,
  scope: TurnScope,
  { elapsedMs, errorJson, reason, status }: Finished,
  occurredAtMs: number,
): Promise<HostOperation> {
  if (topicId && (threadId || !scope.threadId))
    throw new ConnectError('The turn has not ended', Code.Unavailable);
  const at = new Date(occurredAtMs);
  const [row] = await db
    .update(agentOperations)
    .set({
      completedAt: at,
      // Only the parent of a turn hears that its time was up.
      completionReason: (reason === 'timeout'
        ? status
        : reason) as HostOperation['completionReason'],
      ...(errorJson && { error: JSON.parse(errorJson) }),
      processingTimeMs: Number(elapsedMs),
      status: status as HostOperation['status'],
      updatedAt: at,
    })
    .where(and(eq(agentOperations.id, id), notInArray(agentOperations.status, [...endedStatuses])))
    .returning();
  // Somebody else ended it since it was read, and Go sends the event again.
  if (!row) throw new ConnectError('The turn has just ended', Code.Unavailable);
  return row;
}

/**
 * `HostService.OnTurnEvent`. Go stores each event and repeats it until it is
 * confirmed, so an event is only confirmed once its work is done or handed to
 * something that keeps it. Every step of an event is done once.
 */
export class TurnEvents {
  private readonly handling = new Map<string, Promise<void>>();

  constructor(private readonly services: EventServices) {}

  async handle(event: TurnEvent): Promise<void> {
    if (!event.eventId || !event.scope || !event.kind.case)
      throw new ConnectError('Incomplete event', Code.InvalidArgument);

    let work = this.handling.get(event.eventId);
    if (!work) {
      work = this.handleOnce(event).finally(() => this.handling.delete(event.eventId));
      this.handling.set(event.eventId, work);
      // It goes on when Go stops waiting, and the process has to last that long.
      holdUntilSettled(work);
    }
    return work;
  }

  private async handleOnce(event: TurnEvent) {
    const { db, store } = this.services;
    const key = `event:${event.eventId}`;
    if (await store.get(key)) return;
    const operation = await loadOperation(db, event.turnId, event.scope);

    // Another replica may still work on it after Go gave up waiting.
    const lease = `${key}:lease`;
    if (!(await store.setNew(lease, '1', leaseMs)))
      throw new ConnectError('The event is being handled', Code.Unavailable);
    const renewal = setInterval(() => {
      store.set(lease, '1', leaseMs).catch(() => {});
    }, leaseMs / 3);
    try {
      const step: Step = async (name, work) => {
        const done = `${key}:${name}`;
        if (await store.get(done)) return;
        await work();
        await store.set(done, '1', keepMs);
      };
      await runWithScheduledWorkScope(async () => {
        await this.perform(event, operation, step);
        await flushScheduledWork({ timeoutMs: settleMs });
      });
      await store.set(key, '1', keepMs);
    } finally {
      clearInterval(renewal);
      await store.delete(lease);
    }
  }

  private async perform(
    { eventId, kind, occurredAtMs, scope }: TurnEvent,
    op: HostOperation,
    step: Step,
  ) {
    switch (kind.case) {
      case 'approvalRequested': {
        await step('hook', () => announceHeldCalls(this.services.db, op, kind.value));
        await keepApproval(this.services.store, op.id, kind.value.approval);
        return requestReviews(this.services.db, op, scope!, kind.value);
      }
      case 'parked': {
        return this.park(op, scope!, kind.value, Number(occurredAtMs), step);
      }
      case 'resumed': {
        return this.resume(op, scope!);
      }
      case 'toolCancelled': {
        return this.services.cancelTools(op, kind.value.dispatchIds);
      }
      case 'stepCompleted': {
        // Go may report a step after the end. That must not replace the outcome.
        if (await this.services.store.get(endedKey(op.id))) return;
        return step('step', () => announceStep(this.services.db, op, scope!, kind.value));
      }
      case 'finished': {
        const ended = isEnded(op)
          ? op
          : await endDetached(this.services.db, op, scope!, kind.value, Number(occurredAtMs));
        await this.services.store.set(endedKey(op.id), '1', keepMs);
        return this.finish(ended, scope!, kind.value, eventId, step);
      }
    }
  }

  private lifecycle(operation: HostOperation, scope: TurnScope) {
    const { db, followUps } = this.services;
    return new CompletionLifecycle(db, operation.userId, operation.workspaceId ?? undefined, {
      includeShareVisitor: includesVisitor(operation, scope),
      onTopicRunSettled: ({ operationId, topicId }) =>
        followUps.deliverBackgroundResults(operation, { settledOperationId: operationId, topicId }),
    });
  }

  private async park(
    operation: HostOperation,
    scope: TurnScope,
    { status }: Parked,
    occurredAtMs: number,
    step: Step,
  ) {
    // The turn already ended. Its last event tells everything that still matters.
    if (isEnded(operation)) return;
    const state = {
      ...(await turnState(this.services.db, operation, scope)),
      status: status as AgentState['status'],
    };
    const lifecycle = this.lifecycle(operation, scope);
    if (status !== 'waiting_for_client')
      await step('signals', () => lifecycle.emitSignalEvents(operation.id, state, status));
    const durationMs = occurredAtMs - (operation.startedAt ?? operation.createdAt).getTime();
    await step('lifecycle', () =>
      lifecycle.dispatchHooks(operation.id, state, status, { persisted: { durationMs } }),
    );
    // The run did its work and now asks the user, which is when it is charged.
    if (status === 'waiting_for_human')
      await step('fee', () =>
        settleAgentRunFee({
          durationMs,
          operationId: operation.id,
          reason: status,
          userId: operation.userId,
        }),
      );
  }

  /** The user already started this turn, so a full cap does not stop it. */
  private async resume(operation: HostOperation, scope: TurnScope) {
    if (operation.status !== 'running') return;
    await showRunning(this.services.db, operation);
    if (holdsSlot(operation, scope))
      await acquireAgentRunSlot({
        enforce: false,
        holderId: operation.id,
        userId: operation.userId,
      });
    await signalRunMeter({ operationId: operation.id, state: 'working', userId: operation.userId });
  }

  private async finish(
    operation: HostOperation,
    scope: TurnScope,
    { elapsedMs, finalMessageId, reason: endedBy, steers }: Finished,
    eventId: string,
    step: Step,
  ) {
    const { attachTrace, db, followUps, store } = this.services;
    const { id, parentOperationId, taskId, threadId, topicId, userId } = operation;
    const workspaceId = operation.workspaceId ?? undefined;
    const reason = completionReason(operation);
    const durationMs = Number(elapsedMs);
    const state = await turnState(db, operation, scope, finalMessageId);
    const lifecycle = this.lifecycle(operation, scope);
    const traceKey = `event:${eventId}:trace-events`;

    // First, because the parent waits for it.
    if (parentOperationId)
      await step('child', () =>
        reportChild(
          {
            ...this.services,
            deliverBackgroundResults: (parent, topicId) =>
              followUps.deliverBackgroundResults(parent, { topicId }),
          },
          operation,
          scope,
          state,
          endedBy === 'timeout' ? endedBy : reason,
        ),
      );
    await step('signals', async () => {
      const events = await lifecycle.emitSignalEvents(id, state, reason);
      if (events.length) await store.set(traceKey, JSON.stringify(events), keepMs);
    });
    if (taskId && !parentOperationId && isSuccessLikeCompletionReason(reason))
      await step('plan', () =>
        instantiateVerifyPlanOnStart(db, userId, { operationId: id, taskId }, workspaceId),
      );
    await step('lifecycle', () =>
      lifecycle.dispatchHooks(id, state, reason, {
        persisted: { durationMs, transition: { parentOperationId, trigger: operation.trigger } },
        settledAsAbandoned: operation.status === 'abandoned',
      }),
    );
    await step('fee', () => settleAgentRunFee({ durationMs, operationId: id, reason, userId }));
    // Everything waiting on a decision ended with the turn.
    await step('reviews', () => closeReviews(db, operation));
    await step('steers', () => returnSteers(db, store, operation, steers));
    if (operation.status === 'done' && topicId && !parentOperationId && !scope.visitor)
      await step('next', () => followUps.startNext(operation, { threadId, topicId, userId }));
    await step('trace', async () => {
      const resultJson = await store.get(traceKey);
      if (!resultJson) return;
      await attachTrace(
        create(AttachTraceRequestSchema, { eventId, resultJson, turnId: id }),
      ).catch((error) => {
        // Only a diagnostic. Go is asked again unless it can never take it.
        const { code } = ConnectError.from(error);
        if ([Code.DeadlineExceeded, Code.Unavailable].includes(code)) throw error;
        console.warn('[AgentLoop] Cannot attach the signal trace', { error, turnId: id });
      });
    });
  }
}
