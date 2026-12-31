import { create } from '@bufbuild/protobuf';
import { type TurnEvent, TurnEventSchema } from '@lobechat/proto/agent-runtime/host';
import type { RunEngineNote } from '@lobechat/types';
import { and, desc, eq, sql } from 'drizzle-orm';

import { agentOperations, messages, threads, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { storedObject } from '@/database/utils/jsonObject';
import { announceRunChange } from '@/server/services/realtime/runNotices';
import { engineNoteFields } from '@/server/utils/agentLoopObservation/runSummary';
import { countUnstarted, type UnstartedOutcome } from '@/server/utils/agentRuntimeHostObservation';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';
import { holdUntilSettled } from '@/server/utils/scheduleAfterResponse';

import { type HostOperation, isEnded } from '../host/operation';

/** The commit of a turn that Go never held. */
export const UNSTARTED = 'unstarted';

interface Turn {
  agentShare?: { canUseDevice?: boolean; shareId: string; visitorUserId: string };
  commitId?: string;
  engineNote?: RunEngineNote;
  epoch?: number;
  parentDispatchId?: string;
  waited?: boolean;
}
const turnOf = ({ metadata }: Pick<HostOperation, 'metadata'>) => metadata?.turn as Turn;

export interface StartFailure {
  message: string;
  /** What it is counted as. Defaults to `failed`. */
  outcome?: UnstartedOutcome;
  /** Defaults to the type the previous engine has for a run that cannot start. */
  type?: string;
}

interface EndOptions {
  /** Do not wait for the report. `scanTurns` repeats one that fails. */
  detached?: boolean;
  failure?: StartFailure;
  /** Go had the turn, and this server cannot reach it any more. An answer goes on elsewhere. */
  left?: 'answered' | 'stopped';
  /** Runs before the report, when the turn ended here. */
  settle?: () => Promise<void>;
}

/** Hears of the end as if Go had reported it. Repeats of an event do nothing. */
type Report = (event: TurnEvent) => Promise<unknown>;

/**
 * What Go reports once it stored an end, under the ID Go would use for it. Only
 * reads what is stored, so that every report of the turn is the same.
 */
function finishedEvent(operation: HostOperation, answerId: string): TurnEvent {
  const { agentId, completedAt, createdAt, id, parentOperationId, status, topicId } = operation;
  const turn = turnOf(operation);
  const at = completedAt!.getTime();
  return create(TurnEventSchema, {
    eventId: `${id}/finished`,
    kind: {
      case: 'finished',
      value: {
        elapsedMs: BigInt(at - createdAt.getTime()),
        finalMessageId: answerId,
        reason: operation.completionReason ?? status,
        status,
        waited: turn?.waited,
      },
    },
    occurredAtMs: BigInt(at),
    scope: {
      agentId: agentId ?? '',
      groupId: operation.chatGroupId ?? undefined,
      parentDispatchId: turn?.parentDispatchId,
      parentTurnId: parentOperationId ?? undefined,
      threadId: operation.threadId ?? undefined,
      topicId: topicId ?? '',
      trigger: operation.trigger ?? '',
      userId: operation.userId,
      visitor: turn?.agentShare && {
        canUseDevice: turn.agentShare.canUseDevice === true,
        shareId: turn.agentShare.shareId,
        userId: turn.agentShare.visitorUserId,
      },
      workspaceId: operation.workspaceId ?? undefined,
    },
    turnId: id,
  });
}

const errorOf = ({ message, type = 'ServerAgentRuntimeError' }: StartFailure) => ({
  body: { detail: message },
  message,
  type,
});

/** Lets the next turn in, the way Go does when it stores an end. */
async function release(
  db: LobeChatDatabase,
  { id, startedAt, threadId, topicId }: HostOperation,
  at: Date,
  { failure, left }: EndOptions,
) {
  const free = (table: typeof threads | typeof topics) =>
    sql`case when ${table.metadata} #>> '{turnBranch,activeTurnId}' = ${id}
      then jsonb_set(${table.metadata}, '{turnBranch}', (${table.metadata} -> 'turnBranch') || jsonb_build_object(
        'activeTurnId', null, 'historyRev', (${table.metadata} #>> '{turnBranch,historyRev}')::bigint + 1))
      else ${table.metadata} end`;
  if (threadId) {
    // The run that goes on with an answer works in the same thread.
    const mine = sql`${left !== 'answered'} and ${threads.status} = 'processing' and ${threads.metadata} ->> 'operationId' = ${id}`;
    const fields = {
      completedAt: at.toISOString(),
      ...(failure && {
        duration: startedAt ? at.getTime() - startedAt.getTime() : undefined,
        error: failure.message,
      }),
    };
    await db
      .update(threads)
      .set({
        metadata: sql`${free(threads)} || case when ${mine}
          then ${JSON.stringify(fields)}::jsonb else '{}'::jsonb end`,
        status: sql`case when ${mine} then ${failure ? 'failed' : 'cancel'} else ${threads.status} end`,
      })
      .where(and(eq(threads.id, threadId), sql`${threads.metadata} is not null`));
    return;
  }
  const mine = sql`${topics.metadata} #>> '{runningOperation,operationId}' = ${id}`;
  await db
    .update(topics)
    .set({
      metadata: sql`${free(topics)} || case when ${mine}
        then jsonb_build_object('lastSettledOperationId', ${id}::text, 'runningOperation', null)
        else '{}'::jsonb end`,
      status: sql`case when ${mine} and ${topics.status} in ('running', 'waitingForHuman')
        then 'active' else ${topics.status} end`,
    })
    .where(and(eq(topics.id, topicId!), sql`${topics.metadata} is not null`));
}

const readAnswer = async (db: LobeChatDatabase, { id, topicId }: HostOperation) => {
  if (!topicId) return;
  const [answer] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.role, 'assistant'),
        sql`${messages.metadata} ->> 'operationId' = ${id}`,
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  return answer?.id;
};

/**
 * Tells everybody who waits for the end of a turn that `endUnstarted` ended: its
 * parent, hooks, the fee and the place it held. `metadata.turn.unreported` marks
 * the turns whose report may be lost, for a scan to find them. A turn that ended
 * in another way is left alone.
 */
export async function reportUnstarted(db: LobeChatDatabase, turnId: string, report: Report) {
  const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  if (!operation || !isEnded(operation) || turnOf(operation)?.commitId !== UNSTARTED) return;
  await report(finishedEvent(operation, (await readAnswer(db, operation)) ?? ''));
  await db
    .update(agentOperations)
    .set({ metadata: sql`${agentOperations.metadata} #- '{turn,unreported}'` })
    .where(eq(agentOperations.id, turnId));
}

/**
 * Ends a turn Go does not know, as stopped, or as failed when `failure` says
 * why. It ends here, and a Start that is still on its way finds it ended.
 * `report` does what follows every end, and repeats nothing. With `left` it also
 * ends one that Go had, see `./leftTurn`.
 *
 * @returns false when Go took the turn in the meantime
 */
export async function endUnstarted(
  db: LobeChatDatabase,
  turnId: string,
  report: Report,
  options: EndOptions = {},
): Promise<boolean> {
  const { detached, failure, left, settle } = options;
  let note: RunEngineNote | undefined;
  let owner: Pick<HostOperation, 'userId' | 'workspaceId'> | undefined;
  const outcome = await db.transaction(async (tx) => {
    const [seen] = await tx.select().from(agentOperations).where(eq(agentOperations.id, turnId));
    if (!seen) return 'gone';
    // Topic, thread, operation: the order every writer locks them in.
    if (seen.topicId)
      await tx
        .select({ id: topics.id })
        .from(topics)
        .where(eq(topics.id, seen.topicId))
        .for('update');
    if (seen.threadId)
      await tx
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.id, seen.threadId))
        .for('update');
    const [held] = await tx
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId))
      .for('update');
    if (!held) return 'gone';
    note = turnOf(held)?.engineNote;
    owner = { userId: held.userId, workspaceId: held.workspaceId };
    // The report may have been lost the last time.
    if (isEnded(held)) return turnOf(held)?.commitId === UNSTARTED ? 'ended' : 'gone';
    if (turnOf(held)?.epoch && !left) return 'started';

    const at = new Date();
    const waited = held.status.startsWith('waiting');
    const status = failure ? 'error' : left === 'answered' ? 'done' : 'interrupted';
    const error = failure && errorOf(failure);
    await tx
      .update(agentOperations)
      .set({
        completedAt: at,
        completionReason: status,
        ...(error && { error }),
        metadata: sql`jsonb_set(coalesce(${agentOperations.metadata}, '{}'::jsonb), '{turn}',
          coalesce(${agentOperations.metadata} -> 'turn', '{}'::jsonb) || ${JSON.stringify(left === 'answered' ? { commitId: left } : { commitId: UNSTARTED, unreported: true, ...(waited && { waited }) })}::jsonb)`,
        processingTimeMs: at.getTime() - (held.startedAt ?? held.createdAt).getTime(),
        status,
        updatedAt: at,
      })
      .where(eq(agentOperations.id, turnId));
    const inner = tx as unknown as LobeChatDatabase;
    // The answer of a turn that waits is complete.
    const answerId = waited ? undefined : await readAnswer(inner, held);
    if (answerId)
      await tx
        .update(messages)
        .set(
          error
            ? { content: '', error }
            : {
                metadata: sql`${storedObject(messages.metadata)} || '{"interruptedMidStream": true}'::jsonb`,
              },
        )
        .where(eq(messages.id, answerId));
    if (held.topicId) await release(inner, held, at, options);
    return 'stored';
  });
  if (outcome === 'stored') {
    // Not every end has a report, and one may come much later.
    if (owner) announceRunChange({ db, operationId: turnId, ...owner });
    if (left)
      // Go had it, so it is none of those that never started.
      turnLog.info('A turn ended here, without the engine that had it', {
        operationId: turnId,
        outcome: left,
      });
    else {
      const counted = failure ? (failure.outcome ?? 'failed') : 'stopped';
      countUnstarted(counted);
      turnLog.info('A turn ended before the engine had it', {
        ...engineNoteFields(note),
        operationId: turnId,
        outcome: counted,
      });
    }
  }
  if (outcome === 'stored' || outcome === 'ended') {
    await settle?.();
    const reported = reportUnstarted(db, turnId, report);
    if (detached)
      holdUntilSettled(
        reported.catch((error) =>
          turnLog.warn('The end of a turn could not be reported yet', {
            error,
            operationId: turnId,
          }),
        ),
      );
    else await reported;
  }
  return outcome !== 'started';
}
