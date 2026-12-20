import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import {
  agentLoopActions as actions,
  agentLoopHistory as history,
  agentLoopReceipts as receipts,
  agentLoopResultObjects as objects,
  agentOperations,
  messages,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { liveOperationSource } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import type { Receipt } from '@/server/modules/AgentLoop/proto/action_pb';
import { FileS3 } from '@/server/modules/S3';
import { hostPhase } from '@/server/utils/loopHostObservation';

import type { LockedTurn, Scope } from '../state';
import { restoreObject, type Store, unavailable } from './codec';

export type HistoryOwner = Scope & {
  topicId: string;
  agentShare?: LockedTurn['state']['agentShare'];
};
type Item = { event: { reference: string }; receiptId: string | null; value?: Receipt };

export function historyAccess(scope: HistoryOwner) {
  return and(
    liveOperationSource(),
    eq(agentOperations.userId, scope.userId),
    eq(agentOperations.topicId, scope.topicId),
    scope.workspaceId
      ? eq(agentOperations.workspaceId, scope.workspaceId)
      : isNull(agentOperations.workspaceId),
    sql`${agentOperations.metadata}->'loop'->>'accessRevoked' IS DISTINCT FROM 'true'`,
    scope.agentShare
      ? sql`${agentOperations.metadata}->'loop'->'agentShare' = ${JSON.stringify(scope.agentShare)}::jsonb`
      : sql`${agentOperations.metadata}->'loop'->'agentShare' IS NULL`,
  );
}

// Authorization or the durable binding may change while a download is
// outstanding. Discard the whole window before exposing any restored bytes.
async function assertCurrent(
  db: LobeChatDatabase,
  owner: HistoryOwner,
  references: Map<string, string>,
) {
  const rows = await db
    .select({ id: history.id, receipt: receipts.id })
    .from(history)
    .innerJoin(messages, eq(messages.id, history.messageId))
    .innerJoin(agentOperations, eq(agentOperations.id, history.turnId))
    .innerJoin(
      actions,
      and(
        eq(actions.ownerTurn, history.turnId),
        sql`${actions.id}=split_part(regexp_replace(${history.logicalId},'^event:', ''), '/', 1)`,
      ),
    )
    .innerJoin(
      receipts,
      and(eq(receipts.actionId, actions.id), eq(receipts.dispatchId, actions.dispatchId)),
    )
    .innerJoin(objects, eq(objects.receiptId, receipts.id))
    .where(
      and(
        inArray(history.id, [...references.keys()]),
        historyAccess(owner),
        notTrashed(messages.isDeleted),
        eq(messages.topicId, owner.topicId),
        isNotNull(objects.readyAt),
        isNull(objects.retireAt),
      ),
    );
  if (rows.length !== references.size || rows.some((row) => references.get(row.id) !== row.receipt))
    unavailable();
}

// Callers pass only receipts selected by the authorized operation + message
// join. The storage locator is resolved by a database UUID, never user JSON.
export async function restoreResults(
  db: LobeChatDatabase,
  owner: HistoryOwner,
  entries: Item[],
  storage?: Store,
) {
  const missing = new Map<string, Receipt[]>();
  const references = new Map<string, string>();
  for (const { event, receiptId, value } of entries) {
    // An ordinary empty tool *output* is JSON-encoded and nonempty here.
    if (!value || value.resultJson !== '') continue;
    if (!receiptId) unavailable();
    references.set(event.reference, receiptId);
    const group = missing.get(receiptId) ?? [];
    group.push(value);
    missing.set(receiptId, group);
  }
  if (!missing.size) return;
  return hostPhase('result.restore', async () => {
    const rows = await db
      .select()
      .from(objects)
      .where(
        and(
          inArray(objects.receiptId, [...missing.keys()]),
          isNotNull(objects.readyAt),
          isNull(objects.retireAt),
        ),
      );
    if (rows.length !== missing.size) unavailable();
    let store: Store;
    try {
      store = storage ?? new FileS3();
    } catch {
      unavailable();
    }
    // One deadline for the entire history. At most four objects in flight.
    const stop = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(10_000), stop.signal]);
    const results = new Map<string, string>();
    try {
      for (let i = 0; i < rows.length; i += 4) {
        if (signal.aborted) unavailable();
        await Promise.all(
          rows.slice(i, i + 4).map(async (row) => {
            const group = row.receiptId && missing.get(row.receiptId);
            if (!group || !row.receiptId) unavailable();
            const raw = await restoreObject(store, row, group[0], owner, { signal });
            results.set(row.receiptId, raw);
          }),
        );
      }
      if (signal.aborted) unavailable();
      await assertCurrent(db, owner, references);
      for (const [id, raw] of results) for (const value of missing.get(id)!) value.resultJson = raw;
    } finally {
      stop.abort();
    }
  });
}
