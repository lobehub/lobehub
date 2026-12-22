import type { LoopExternalUsage } from '@lobechat/types';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { deliverHeteroTurnUsage } from '@/business/server/agent-run/loopDelivery';
import { agentLoopOutbox as outbox, agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { attachedOperationSource } from '@/database/utils/operationSource';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { type LockedTurn, sha256 } from '../state';

export type UsageDelivery = { id: string; acceptedSeq: number };
const count = z.number().int().nonnegative().max(2147483647).optional();
const label = z
  .string()
  .regex(/^[\w.:+@/-]{1,128}(?:\[\d{1,4}[km]\])?$/i)
  .optional();
const usageSchema = z.object({
  messageId: z.string().min(1).max(256),
  model: label,
  provider: label,
  subagent: z.boolean(),
  usage: z.object({
    inputCachedTokens: count,
    inputCacheMissTokens: count,
    inputWriteCacheTokens: count,
    outputReasoningTokens: count,
    totalOutputTokens: count,
  }),
});

const usageKey = (turnId: string, messageId: string) =>
  'external-usage:' + sha256(JSON.stringify([turnId, messageId]));

/** A provider stop can only act on the exact unacknowledged observation.
 * The caller holds the operation lock used by ingest and the provider holds
 * the original reservation through the command's commit. */
export type MeterStop = {
  expiresAt: Date;
  messageId: string;
  sourceSeq: number;
  serialize: <T>(commit: () => Promise<T>) => Promise<T | undefined>;
};

export async function currentUsage({ db, row, state }: LockedTurn, meter: MeterStop) {
  if (!state.external) return false;
  const [pending] = await db
    .select({ owner: outbox.handoff })
    .from(outbox)
    .where(
      and(
        eq(outbox.deploymentId, state.deploymentId),
        eq(outbox.eventId, usageKey(row.id, meter.messageId)),
        eq(outbox.turnId, row.id),
        eq(outbox.kind, 'external-usage'),
        eq(outbox.acceptedSeq, meter.sourceSeq),
        eq(outbox.generation, state.generation),
        isNull(outbox.ackAt),
        sql`clock_timestamp() < ${meter.expiresAt.toISOString()}::timestamptz`,
      ),
    )
    .for('update');
  return (
    pending?.owner?.kind === 'usage' &&
    pending.owner.userId === row.userId &&
    pending.owner.workspaceId === row.workspaceId
  );
}

/** Cumulative counts only. A device cannot supply the billable actor, the
 * acceptance timestamp or the operation. Unknown nested fields never leave
 * the reducer, even when an adapter attaches additional private metadata. */
export function collectExternalUsage() {
  const pending = new Map<string, LoopExternalUsage>();
  const collect = (observation: unknown) => {
    if (!deliverHeteroTurnUsage) return;
    const accepted = usageSchema.safeParse(observation);
    if (!accepted.success) return;
    const { usage, messageId } = accepted.data;
    if (!Object.values(usage).some((value) => value !== undefined)) return;
    if ((usage.outputReasoningTokens ?? 0) > (usage.totalOutputTokens ?? 0)) return;
    pending.set(messageId, accepted.data);
  };
  return { collect, pending };
}

/** Commit the latest cumulative observation in the same transaction as the
 * projection and producer ACK. Replacing an in-flight observation preserves
 * the first server timestamp and fences its late acknowledgment. */
export async function enqueueExternalUsage(
  { db, row, state }: LockedTurn,
  reports: Map<string, LoopExternalUsage>,
  sourceSeq: number,
) {
  if (!reports.size) return [];
  const firstRetry = sql`now() + interval '10 seconds'`;
  return db
    .insert(outbox)
    .values(
      [...reports.values()].map((externalUsage) => ({
        acceptedSeq: sourceSeq,
        deploymentId: state.deploymentId,
        eventId: usageKey(row.id, externalUsage.messageId),
        externalUsage,
        handoff: { kind: 'usage' as const, userId: row.userId, workspaceId: row.workspaceId },
        generation: state.generation,
        kind: 'external-usage' as const,
        nextAt: firstRetry,
        turnId: row.id,
      })),
    )
    .onConflictDoUpdate({
      target: [outbox.deploymentId, outbox.eventId],
      set: {
        acceptedSeq: sourceSeq,
        generation: state.generation,
        ackAt: null,
        attempts: 0,
        externalUsage: sql`excluded.external_usage`,
        handoff: sql`excluded.handoff`,
        nextAt: firstRetry,
      },
      setWhere: lt(outbox.acceptedSeq, sourceSeq),
    })
    .returning({ id: outbox.id, acceptedSeq: outbox.acceptedSeq });
}

export async function deliverExternalUsage(
  db: LobeChatDatabase,
  deploymentId: string,
  event: UsageDelivery,
) {
  const pending = and(
    eq(outbox.id, event.id),
    eq(outbox.kind, 'external-usage'),
    eq(outbox.deploymentId, deploymentId),
    eq(outbox.acceptedSeq, event.acceptedSeq),
    isNull(outbox.ackAt),
  );
  const [accepted] = await db
    .select({
      externalUsage: outbox.externalUsage,
      occurredAt: outbox.createdAt,
      operationId: outbox.turnId,
      handoff: outbox.handoff,
      attached: attachedOperationSource(),
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(outbox)
    .leftJoin(agentOperations, eq(agentOperations.id, outbox.turnId))
    .where(pending);
  if (!accepted) return;
  const identity = accepted.handoff;
  if (
    identity?.kind !== 'usage' ||
    (accepted.userId &&
      (identity.userId !== accepted.userId || identity.workspaceId !== accepted.workspaceId))
  )
    throw new Error('Usage owner changed');
  await deliverAcceptedUsage(
    { ...accepted, userId: identity.userId, workspaceId: identity.workspaceId },
    event.acceptedSeq,
    accepted.attached ? undefined : true,
  );
  await db
    .update(outbox)
    .set({ ackAt: sql`now()`, externalUsage: null, handoff: null })
    .where(pending);
}

/** Both the original outbox and a raced operation deletion preserve this
 * exact producer identity, sequence and initial acceptance time. */
export async function deliverAcceptedUsage(
  accepted: {
    userId: string;
    workspaceId: string | null;
    operationId: string;
    externalUsage: LoopExternalUsage | null;
    occurredAt: Date;
  },
  sourceSeq: number,
  retired?: true,
) {
  if (!deliverHeteroTurnUsage || !accepted.externalUsage) {
    throw new Error('External usage consumer unavailable');
  }
  await deliverHeteroTurnUsage(
    {
      ...usageSchema.parse(accepted.externalUsage),
      operationId: accepted.operationId,
      userId: accepted.userId,
      workspaceId: accepted.workspaceId ?? undefined,
    },
    { sourceSeq, occurredAt: accepted.occurredAt, ...(retired ? { retired } : {}) },
  );
}

/** The first attempt is best-effort. A stopped host or a failed consumer
 * leaves the row due for the regular outbox drainer after the short lease. */
export function scheduleUsage(db: LobeChatDatabase, deploymentId: string, items: UsageDelivery[]) {
  if (items.length)
    afterUnscoped(async () => {
      for (const item of items) {
        try {
          await deliverExternalUsage(db, deploymentId, item);
        } catch {
          console.warn('[AgentLoop] External usage delivery deferred', { eventId: item.id });
        }
      }
    });
}
