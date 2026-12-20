import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';

import {
  agentLoopActions as actions,
  agentLoopInbox as inbox,
  agentLoopReceipts as receipts,
  agentLoopResultObjects as objects,
  agentOperations as operations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { FileS3 } from '@/server/modules/S3';
import { hostPhase, objectIo } from '@/server/utils/loopHostObservation';

import { cleanupBatchSize, startCleanupPoll } from '../cleanupSchedule';
import { decode, encode, scopeKey } from '../state';
import { objectKey, persistObject, type ResultLocator, type Store, unavailable } from './codec';
import { resultThreshold } from './queue';

type Job = ResultLocator & {
  attempts: number;
  receiptId: string | null;
  retireAt: Date | null;
};

// Lease only the small locator. Result bytes and all storage traffic stay
// outside the claim transaction, and competing servers skip busy jobs.
async function claim(db: LobeChatDatabase, deployment: string, retiredOnly: boolean) {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: objects.id })
      .from(objects)
      .where(
        and(
          eq(objects.deploymentId, deployment),
          retiredOnly
            ? isNull(objects.receiptId)
            : or(isNull(objects.readyAt), isNull(objects.receiptId)),
          lte(objects.nextAt, sql`now()`),
          or(isNull(objects.retireAt), lte(objects.retireAt, sql`now()`)),
        ),
      )
      .orderBy(asc(objects.nextAt), asc(objects.id))
      .limit(cleanupBatchSize)
      .for('update', { skipLocked: true });
    if (!rows.length) return [];
    return tx
      .update(objects)
      .set({
        attempts: sql`${objects.attempts}+1`,
        nextAt: sql`now()+interval '2 minutes' * power(2,least(${objects.attempts},5))`,
      })
      .where(
        inArray(
          objects.id,
          rows.map((row) => row.id),
        ),
      )
      .returning({
        id: objects.id,
        attempts: objects.attempts,
        deploymentId: objects.deploymentId,
        receiptId: objects.receiptId,
        retireAt: objects.retireAt,
        digest: objects.digest,
        scope: objects.scope,
        size: objects.size,
      });
  });
}

function leased(job: Job) {
  return and(eq(objects.id, job.id), eq(objects.attempts, job.attempts));
}

// ON DELETE SET NULL severs access in the same transaction as deletion.
// Even an unconfirmed PUT is tracked. Wait a full grace period *after*
// observing the missing reference, then retry DELETE until acknowledged.
async function collect(db: LobeChatDatabase, job: Job, store: Store) {
  const removed = and(leased(job), isNull(objects.receiptId));
  if (!job.retireAt) {
    const afterGrace = sql`now()+interval '24 hours'`;
    await db.update(objects).set({ retireAt: afterGrace, nextAt: afterGrace }).where(removed);
    return;
  }
  await objectIo(
    'result.delete',
    () => store.deleteFile(objectKey(job), { abortSignal: AbortSignal.timeout(10_000) }),
    () => 0,
  );
  await db.delete(objects).where(and(removed, lte(objects.retireAt, sql`now()`)));
}

async function archive(db: LobeChatDatabase, job: Job, store: Store) {
  if (!job.receiptId) return collect(db, job, store);
  const receiptId = job.receiptId;
  const [row] = await db
    .select({
      owner: actions.ownerTurn,
      receipt: receipts.receipt,
      action: actions.id,
      dispatch: actions.dispatchId,
      topicId: operations.topicId,
      userId: operations.userId,
      workspaceId: operations.workspaceId,
      sealed: sql<number>`coalesce((${operations.metadata}->'loop'->>'sealedSeq')::integer,0)`,
    })
    .from(receipts)
    .innerJoin(actions, eq(actions.id, receipts.actionId))
    .innerJoin(operations, eq(operations.id, actions.ownerTurn))
    .where(
      and(
        eq(receipts.id, receiptId),
        isNull(operations.sourceDeletedAt),
        eq(receipts.dispatchId, actions.dispatchId),
        sql`${operations.metadata}->'loop'->>'deploymentId'=${job.deploymentId}`,
        sql`${operations.metadata}->'loop'->>'phase'='committed'`,
      ),
    );
  if (!row) return;
  const receipt = decode(ReceiptSchema, row.receipt);
  if (receipt.actionId !== row.action || receipt.dispatchId !== row.dispatch) unavailable();
  const [entry] = await db
    .select({
      id: inbox.id,
      command: inbox.command,
      seq: inbox.seq,
      turn: inbox.turnId,
      successor: inbox.successorTurnId,
    })
    .from(inbox)
    .where(
      and(
        eq(inbox.scopeKey, scopeKey(row)),
        eq(inbox.commandId, 'receipt:' + row.dispatch),
        eq(inbox.kind, 'receipt'),
      ),
    );
  // A late receipt can be the durable cause of a new Turn. Its owner must
  // finish before either copy can be compacted, including across takeovers.
  if (
    entry &&
    (entry.successor
      ? entry.successor !== row.owner
      : entry.turn !== row.owner || entry.seq > row.sealed)
  )
    return;
  const command = entry && decode(CommandSchema, entry.command);
  if (command) {
    if (
      command.action?.receipt?.actionId !== row.action ||
      command.action.receipt.dispatchId !== row.dispatch ||
      command.action.receipt.resultJson !== receipt.resultJson
    )
      unavailable();
    command.action.receipt.resultJson = '';
  }
  await persistObject(store, job, receipt, row);
  receipt.resultJson = '';
  await db.transaction(async (tx) => {
    const [same] = await tx
      .select({ id: actions.id })
      .from(actions)
      .where(
        and(
          eq(actions.id, row.action),
          eq(actions.ownerTurn, row.owner),
          eq(actions.dispatchId, row.dispatch),
        ),
      )
      .for('update');
    if (!same) return;
    const [bound] = await tx
      .update(objects)
      .set({ readyAt: sql`now()`, nextAt: sql`now()` })
      .where(
        and(
          leased(job),
          eq(objects.receiptId, receiptId),
          isNull(objects.readyAt),
          isNull(objects.retireAt),
        ),
      )
      .returning({ id: objects.id });
    if (!bound) return;
    const [saved] = await tx
      .update(receipts)
      .set({ receipt: encode(ReceiptSchema, receipt) })
      .where(and(eq(receipts.id, receiptId), eq(receipts.receipt, row.receipt)))
      .returning({ id: receipts.id });
    if (!saved) unavailable();
    if (entry && command) {
      const [updated] = await tx
        .update(inbox)
        .set({ command: encode(CommandSchema, command) })
        .where(and(eq(inbox.id, entry.id), eq(inbox.command, entry.command)))
        .returning({ id: inbox.id });
      if (!updated) unavailable();
    }
  });
}

export async function drainResultObjects(
  db: LobeChatDatabase,
  deployment: string,
  store?: Store,
  retiredOnly = false,
) {
  const jobs = await claim(db, deployment, retiredOnly);
  if (!jobs.length) return false;
  const storage = store ?? new FileS3();
  for (const job of jobs) {
    try {
      await hostPhase('result.archive', () => archive(db, job, storage));
    } catch {
      console.warn('[AgentLoop] Tool result storage deferred', { attempt: job.attempts });
    }
  }
  return jobs.length === cleanupBatchSize;
}

// A slow object store must never stall admission, settlement or the outbox.
export function startResultStorage(db: LobeChatDatabase, deployment: string) {
  // Disabling new uploads must never strand already retired objects.
  startCleanupPoll(
    () => drainResultObjects(db, deployment, undefined, resultThreshold() === undefined),
    () => console.warn('[AgentLoop] Tool result maintenance deferred'),
  );
}
