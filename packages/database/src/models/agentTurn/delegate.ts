import { and, eq, or, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { asyncTasks as jobs } from '../../schemas/asyncTask';
import type { LobeChatDatabase } from '../../type';
import { taskId, type TaskOwner, taskScope, taskTypes } from './tasks';

type Entry = { sourceSeq: number; eventKey: string; digest: string };
type Receipt = { key: string; seq: number; digest: string };

// One acknowledged device batch, irrespective of token count. A new request
// can use different batch boundaries. Reconcile individual key/sequence pairs
// against the indexed batch summaries under the operation lock.
export async function readDelegated(db: LobeChatDatabase, turnId: string, items: Entry[]) {
  const rows = await db
    .select({ receipts: sql<Receipt[]>`${jobs.metadata}->'events'` })
    .from(jobs)
    .where(
      and(
        eq(jobs.type, taskTypes.delegate),
        eq(jobs.inferenceId, turnId),
        or(
          ...items.map(
            (item) =>
              sql`${jobs.metadata} @> ${JSON.stringify({ events: [{ key: item.eventKey }] })}::jsonb`,
          ),
        ),
      ),
    );
  const keys = new Set(items.map((item) => item.eventKey));
  return rows.flatMap((row) => row.receipts.filter((r) => keys.has(r.key)));
}

export function acknowledgeBatch(
  db: LobeChatDatabase,
  owner: TaskOwner & { id: string },
  items: Entry[],
) {
  return db.insert(jobs).values({
    ...taskScope(owner),
    id: taskId('delegate', owner.id, items[0].sourceSeq),
    inferenceId: owner.id,
    type: taskTypes.delegate,
    status: 'acknowledged',
    metadata: {
      events: items.map(({ eventKey, sourceSeq, digest }) => ({
        key: eventKey,
        seq: sourceSeq,
        digest,
      })),
    },
  });
}

export const delegatedEvents = new QueryBuilder()
  .select({ id: sql<string>`e->>'key'`.as('event_id'), turnId: jobs.inferenceId })
  .from(jobs)
  .innerJoin(sql`lateral jsonb_array_elements(${jobs.metadata}->'events') e`, sql`true`)
  .where(eq(jobs.type, taskTypes.delegate))
  .as('delegated_events');
