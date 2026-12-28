import { create } from '@bufbuild/protobuf';
import { type TurnEvent, TurnEventSchema } from '@lobechat/proto/loop/host';
import { and, eq, sql } from 'drizzle-orm';

import { agentOperations, messages, threads, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { loopLog } from '@/server/utils/agentLoopLog';
import { countUnstarted, type UnstartedOutcome } from '@/server/utils/loopHostObservation';

import { type HostOperation, isEnded } from '../host/operation';

/** The commit of a turn that Go never held. */
export const UNSTARTED = 'unstarted';

interface Loop {
  agentShare?: { canUseDevice?: boolean; shareId: string; visitorUserId: string };
  commitId?: string;
  epoch?: number;
  parentDispatchId?: string;
}
const loopOf = ({ metadata }: Pick<HostOperation, 'metadata'>) => metadata?.loop as Loop;

export interface StartFailure {
  message: string;
  /** What it is counted as. Defaults to `failed`. */
  outcome?: UnstartedOutcome;
  /** Defaults to the type the previous engine has for a run that cannot start. */
  type?: string;
}

/** Hears of the end as if Go had reported it. Repeats of an event do nothing. */
type Report = (event: TurnEvent) => Promise<unknown>;

/**
 * What Go reports once it stored an end, under the ID Go would use for it. Only
 * reads what is stored, so that every report of the turn is the same.
 */
function finishedEvent(operation: HostOperation, answerId: string): TurnEvent {
  const { agentId, completedAt, createdAt, id, parentOperationId, status, topicId } = operation;
  const loop = loopOf(operation);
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
      },
    },
    occurredAtMs: BigInt(at),
    scope: {
      agentId: agentId ?? '',
      groupId: operation.chatGroupId ?? undefined,
      parentDispatchId: loop?.parentDispatchId,
      parentTurnId: parentOperationId ?? undefined,
      threadId: operation.threadId ?? undefined,
      topicId: topicId ?? '',
      trigger: operation.trigger ?? '',
      userId: operation.userId,
      visitor: loop?.agentShare && {
        canUseDevice: loop.agentShare.canUseDevice === true,
        shareId: loop.agentShare.shareId,
        userId: loop.agentShare.visitorUserId,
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
  failure?: StartFailure,
) {
  const free = (table: typeof threads | typeof topics) =>
    sql`case when ${table.metadata} #>> '{loopBranch,activeTurnId}' = ${id}
      then jsonb_set(${table.metadata}, '{loopBranch}', (${table.metadata} -> 'loopBranch') || jsonb_build_object(
        'activeTurnId', null, 'historyRev', (${table.metadata} #>> '{loopBranch,historyRev}')::bigint + 1))
      else ${table.metadata} end`;
  if (threadId) {
    const mine = sql`${threads.status} = 'processing' and ${threads.metadata} ->> 'operationId' = ${id}`;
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
    );
  return answer?.id;
};

/**
 * Tells everybody who waits for the end of a turn that `endUnstarted` ended: its
 * parent, hooks, the fee and the place it held. `metadata.loop.unreported` marks
 * the turns whose report may be lost, for a scan to find them. A turn that ended
 * in another way is left alone.
 */
export async function reportUnstarted(db: LobeChatDatabase, turnId: string, report: Report) {
  const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  if (!operation || !isEnded(operation) || loopOf(operation)?.commitId !== UNSTARTED) return;
  await report(finishedEvent(operation, (await readAnswer(db, operation)) ?? ''));
  await db
    .update(agentOperations)
    .set({ metadata: sql`${agentOperations.metadata} #- '{loop,unreported}'` })
    .where(eq(agentOperations.id, turnId));
}

/**
 * Ends a turn Go does not know, as stopped, or as failed when `failure` says
 * why. It ends here, and a Start that is still on its way finds it ended.
 * `report` does what follows every end, and repeats nothing.
 *
 * @returns false when Go took the turn in the meantime
 */
export async function endUnstarted(
  db: LobeChatDatabase,
  turnId: string,
  report: Report,
  failure?: StartFailure,
): Promise<boolean> {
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
    // The report may have been lost the last time.
    if (isEnded(held)) return loopOf(held)?.commitId === UNSTARTED ? 'ended' : 'gone';
    if (loopOf(held)?.epoch) return 'started';

    const at = new Date();
    const status = failure ? 'error' : 'interrupted';
    const error = failure && errorOf(failure);
    await tx
      .update(agentOperations)
      .set({
        completedAt: at,
        completionReason: status,
        ...(error && { error }),
        metadata: sql`jsonb_set(coalesce(${agentOperations.metadata}, '{}'::jsonb), '{loop}',
          coalesce(${agentOperations.metadata} -> 'loop', '{}'::jsonb) || ${JSON.stringify({ commitId: UNSTARTED, unreported: true })}::jsonb)`,
        processingTimeMs: at.getTime() - (held.startedAt ?? held.createdAt).getTime(),
        status,
        updatedAt: at,
      })
      .where(eq(agentOperations.id, turnId));
    const inner = tx as unknown as LobeChatDatabase;
    const answerId = await readAnswer(inner, held);
    if (answerId)
      await tx
        .update(messages)
        .set(
          error
            ? { content: '', error }
            : {
                metadata: sql`coalesce(${messages.metadata}, '{}'::jsonb) || '{"interruptedMidStream": true}'::jsonb`,
              },
        )
        .where(eq(messages.id, answerId));
    if (held.topicId) await release(inner, held, at, failure);
    return 'stored';
  });
  if (outcome === 'stored') {
    const counted = failure ? (failure.outcome ?? 'failed') : 'stopped';
    countUnstarted(counted);
    loopLog.info('A turn ended before the engine had it', {
      operationId: turnId,
      outcome: counted,
    });
  }
  if (outcome === 'stored' || outcome === 'ended') await reportUnstarted(db, turnId, report);
  return outcome !== 'started';
}
