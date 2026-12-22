import type { AgentTraceArchive, LoopHandoff } from '@lobechat/types';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { agentLoopOutbox as jobs, agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { attachedOperationSource, loopAccessNotRevoked } from '@/database/utils/operationSource';

type Publication = Extract<LoopHandoff, { kind: 'publication' }>;
export type Summary = {
  format: 2;
  ref: string;
  revision: number;
  state: string;
  covered: number;
  received: number;
  expected: number | null;
  expiresAt: number;
};
export const summaryColumn = sql<Summary | null>`${op.metadata}->'loopTrace'`;
export const canRetainTrace = () => and(attachedOperationSource(), loopAccessNotRevoked());
export const recordable = (id: string, deployment?: string) =>
  and(
    eq(op.id, id),
    canRetainTrace(),
    sql`${op.metadata}->'loop'->>'tracePolicy'='full'`,
    deployment ? sql`${op.metadata}->'loop'->>'deploymentId'=${deployment}` : undefined,
  );
export const unexpired = () =>
  sql`(${summaryColumn}->>'expiresAt')::bigint>extract(epoch from clock_timestamp())*1000`;

/** Register the only prefix an uploader may use before sending its first byte.
 * This row has no cascading FK, including for a workspace hard delete. */
export async function trackPrefix(
  db: LobeChatDatabase,
  deploymentId: string,
  turnId: string,
  prefix: string,
  expiresAt: Date,
) {
  await db
    .insert(jobs)
    .values({
      kind: 'purge',
      eventId: 'purge:' + turnId,
      deploymentId,
      turnId,
      generation: 0,
      acceptedSeq: 0,
      handoff: { kind: 'purge', prefix, expiresAt: expiresAt.getTime() },
      nextAt: new Date(Math.min(expiresAt.getTime(), Date.now() + 300_000)),
    })
    .onConflictDoNothing();
}

export async function checkAt(
  db: LobeChatDatabase,
  deploymentId: string,
  turnId: string,
  revision: number,
  at: Date | 'now' | null,
) {
  // The queue compares next_at against PostgreSQL now(). Even a few
  // milliseconds of host skew must not defer a ready snapshot by a poll.
  const nextAt = at === 'now' ? sql`now()` : at;
  const eventId = 'archive:' + turnId;
  if (!nextAt) {
    await db
      .update(jobs)
      .set({ ackAt: new Date() })
      .where(
        and(eq(jobs.deploymentId, deploymentId), eq(jobs.eventId, eventId), isNull(jobs.ackAt)),
      );
    return;
  }
  await db
    .insert(jobs)
    .values({
      kind: 'archive',
      turnId,
      deploymentId,
      eventId,
      nextAt,
      generation: revision,
      acceptedSeq: 0,
    })
    .onConflictDoUpdate({
      target: [jobs.deploymentId, jobs.eventId],
      set: { nextAt, generation: revision, ackAt: null, attempts: 0 },
    });
}

// Serialize only cursor allocation, after all object IO. A commit-order
// cursor covers late exports and restorations of very old operations.
export async function publishEvent(
  db: LobeChatDatabase,
  deploymentId: string,
  turnId: string,
  publication: Omit<Publication, 'kind'>,
) {
  const { revision, event } = publication;
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${deploymentId},422))`);
  const cursor = sql`greatest(clock_timestamp(),
  (select ack_at + interval '1 microsecond' from agent_loop_outbox
   where deployment_id=${deploymentId} and ack_at is not null and kind='published' order by ack_at desc limit 1))`;
  await db
    .insert(jobs)
    .values({
      kind: 'published',
      eventId: 'trace:' + turnId + ':' + revision + ':' + event,
      turnId,
      deploymentId,
      generation: revision,
      acceptedSeq: 0,
      ackAt: cursor,
      handoff: { kind: 'publication', ...publication },
    })
    .onConflictDoNothing();
}

export async function publishRoot(
  db: LobeChatDatabase,
  next: AgentTraceArchive,
  ref: string,
  previous: string | undefined,
  epoch: number,
) {
  const { operationId: id, deploymentId, revision, state, retryAt } = next;
  const head: Summary = {
    format: 2,
    ref,
    revision,
    state,
    covered: next.coveredSeq,
    received: next.receivedSeq,
    expected: next.expectedSeq,
    expiresAt: next.expiresAt.getTime(),
  };
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(op)
      .set({
        metadata: sql`jsonb_set(${op.metadata},'{loopTrace}',${JSON.stringify(head)}::jsonb)`,
        traceS3Key: null,
      })
      .where(
        and(
          recordable(id, deploymentId),
          sql`coalesce(${summaryColumn}->>'ref','')=${previous ?? ''}`,
          sql`(${op.metadata}->'loop'->>'epoch')::int=${epoch}`,
          sql`clock_timestamp()<${next.expiresAt.toISOString()}::timestamptz`,
          sql`(coalesce(${op.metadata}->'loop'->>'phase','')<>'committed'
        or coalesce((${op.metadata}->'loop'->>'traceSeq')::int,0)>=${next.receivedSeq})`,
        ),
      )
      .returning({ id: op.id, completedAt: op.completedAt });
    if (!updated) return false;
    const schedule =
      updated.completedAt &&
      state !== 'incomplete' &&
      next.coveredSeq &&
      (state === 'ready' || !retryAt)
        ? 'now'
        : retryAt;
    await checkAt(tx, deploymentId, id, revision, schedule);
    await publishEvent(tx, deploymentId, id, { revision, state, event: 'revision' });
    return true;
  });
}

export async function archiveSummaries(db: LobeChatDatabase, ids: string[]) {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: op.id, head: summaryColumn })
    .from(op)
    .where(
      and(
        inArray(op.id, ids),
        canRetainTrace(),
        sql`${op.metadata}->'loop'->>'tracePolicy'='full'`,
      ),
    );
  return new Map(
    rows.flatMap(({ id, head }) =>
      !head
        ? []
        : [
            [
              id,
              {
                id,
                covered: head.covered,
                expected: head.expected,
                version: head.revision,
                state: head.expiresAt <= Date.now() ? 'expired' : head.state,
              },
            ] as const,
          ],
    ),
  );
}
