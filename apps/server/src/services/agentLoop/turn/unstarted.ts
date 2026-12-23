import { create } from '@bufbuild/protobuf';
import { and, eq, sql } from 'drizzle-orm';

import { agentOperations, messages, threads, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { type TurnEvent, TurnEventSchema } from '@/server/modules/AgentLoop/proto/host_pb';

import { type HostOperation, isEnded } from '../host/operation';
import { visitorOf } from './access';

/** The commit of a turn that Go never held. */
export const UNSTARTED = 'unstarted';

type Loop = { commitId?: string; epoch?: number } | undefined;
const loopOf = ({ metadata }: Pick<HostOperation, 'metadata'>) => metadata?.loop as Loop;

/** What Go reports once it stored an end, under the ID Go would use for it. */
function finishedEvent(operation: HostOperation, answerId: string): TurnEvent {
  const { agentId, completedAt, createdAt, id, metadata, parentOperationId, topicId } = operation;
  const visitor = visitorOf(operation);
  const at = completedAt!.getTime();
  return create(TurnEventSchema, {
    eventId: `${id}/finished`,
    kind: {
      case: 'finished',
      value: {
        elapsedMs: BigInt(at - createdAt.getTime()),
        finalMessageId: answerId,
        reason: 'interrupted',
        status: 'interrupted',
      },
    },
    occurredAtMs: BigInt(at),
    scope: {
      agentId: agentId ?? '',
      parentDispatchId: (metadata?.loop as { parentDispatchId?: string } | undefined)
        ?.parentDispatchId,
      parentTurnId: parentOperationId ?? undefined,
      threadId: operation.threadId ?? undefined,
      topicId: topicId ?? '',
      trigger: operation.trigger ?? '',
      userId: operation.userId,
      visitor: visitor && { shareId: visitor.shareId, userId: visitor.visitorUserId },
      workspaceId: operation.workspaceId ?? undefined,
    },
    turnId: id,
  });
}

/** Lets the next turn in, the way Go does when it stores an end. */
async function release(db: LobeChatDatabase, { id, threadId, topicId }: HostOperation, at: Date) {
  const free = (table: typeof threads | typeof topics) =>
    sql`case when ${table.metadata} #>> '{loopBranch,activeTurnId}' = ${id}
      then jsonb_set(${table.metadata}, '{loopBranch}', (${table.metadata} -> 'loopBranch') || jsonb_build_object(
        'activeTurnId', null, 'historyRev', (${table.metadata} #>> '{loopBranch,historyRev}')::bigint + 1))
      else ${table.metadata} end`;
  if (threadId) {
    const mine = sql`${threads.status} = 'processing' and ${threads.metadata} ->> 'operationId' = ${id}`;
    await db
      .update(threads)
      .set({
        metadata: sql`${free(threads)} || case when ${mine}
          then ${JSON.stringify({ completedAt: at.toISOString() })}::jsonb else '{}'::jsonb end`,
        status: sql`case when ${mine} then 'cancel' else ${threads.status} end`,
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

/**
 * Stops a turn Go does not know. It ends here, and a Start that is still on its
 * way finds it ended. `report` does what follows every end, and repeats nothing.
 *
 * @returns false when Go took the turn in the meantime
 */
export async function endUnstarted(
  db: LobeChatDatabase,
  turnId: string,
  report: (event: TurnEvent) => Promise<unknown>,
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
    const [answer] = held.topicId
      ? await tx
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.topicId, held.topicId),
              eq(messages.role, 'assistant'),
              sql`${messages.metadata} ->> 'operationId' = ${turnId}`,
            ),
          )
      : [];
    if (isEnded(held))
      // The report may have been lost the last time.
      return loopOf(held)?.commitId === UNSTARTED ? { answer, operation: held } : 'gone';
    if (loopOf(held)?.epoch) return 'started';

    const at = new Date();
    const [operation] = await tx
      .update(agentOperations)
      .set({
        completedAt: at,
        completionReason: 'interrupted',
        metadata: sql`jsonb_set(coalesce(${agentOperations.metadata}, '{}'::jsonb), '{loop}',
          coalesce(${agentOperations.metadata} -> 'loop', '{}'::jsonb) || ${JSON.stringify({ commitId: UNSTARTED })}::jsonb)`,
        processingTimeMs: at.getTime() - (held.startedAt ?? held.createdAt).getTime(),
        status: 'interrupted',
        updatedAt: at,
      })
      .where(eq(agentOperations.id, turnId))
      .returning();
    if (answer)
      await tx
        .update(messages)
        .set({
          metadata: sql`coalesce(${messages.metadata}, '{}'::jsonb) || '{"interruptedMidStream": true}'::jsonb`,
        })
        .where(eq(messages.id, answer.id));
    if (held.topicId) await release(tx as unknown as LobeChatDatabase, held, at);
    return { answer, operation };
  });
  if (typeof outcome === 'string') return outcome === 'gone';
  await report(finishedEvent(outcome.operation, outcome.answer?.id ?? ''));
  return true;
}
