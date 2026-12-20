import { and, inArray, isNotNull, isNull } from 'drizzle-orm';

import { agentLoopResultObjects as objects } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { Receipt } from '@/server/modules/AgentLoop/proto/action_pb';
import { FileS3 } from '@/server/modules/S3';

import { type Owner, restoreObject, type Store, unavailable } from './codec';

// Callers pass only receipts selected by the authorized operation + message
// join. The storage locator is resolved by a database UUID, never user JSON.
export async function restoreResults(
  db: LobeChatDatabase,
  owner: Owner,
  entries: { receiptId: string | null; value?: Receipt }[],
  storage?: Store,
) {
  const missing = new Map<string, Receipt[]>();
  for (const { receiptId, value } of entries) {
    // An ordinary empty tool *output* is JSON-encoded and nonempty here.
    if (!value || value.resultJson !== '') continue;
    if (!receiptId) unavailable();
    const group = missing.get(receiptId) ?? [];
    group.push(value);
    missing.set(receiptId, group);
  }
  if (!missing.size) return;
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
  // One metadata lookup and at most four simultaneous downloads. Reused
  // calls in a single window share the read, not a cross-principal cache.
  for (let i = 0; i < rows.length; i += 4) {
    await Promise.all(
      rows.slice(i, i + 4).map(async (row) => {
        const group = row.receiptId && missing.get(row.receiptId);
        if (!group) unavailable();
        const raw = await restoreObject(store, row, group[0], owner);
        for (const value of group) value.resultJson = raw;
      }),
    );
  }
}
