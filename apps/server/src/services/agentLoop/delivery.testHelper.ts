import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { agentLoopOutbox as outbox, agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

const actor = sql<string>`${outbox.handoff}->>'userId'`;
export const reservations = new QueryBuilder()
  .select({
    userId: actor.as('reservation_owner'),
    turnId: outbox.turnId,
    phase: sql<string>`${outbox.handoff}->>'phase'`.as('phase'),
    holderId: sql<string>`${outbox.handoff}->>'holderId'`.as('holder'),
    lastError: sql<string | null>`${outbox.handoff}->>'lastError'`.as('last_error'),
  })
  .from(outbox)
  .where(eq(outbox.kind, 'admission'))
  .as('reservation');

export function clearDeliveries(db: LobeChatDatabase, userId: string) {
  return db
    .delete(outbox)
    .where(
      or(
        eq(actor, userId),
        inArray(
          outbox.turnId,
          db
            .select({ id: agentOperations.id })
            .from(agentOperations)
            .where(eq(agentOperations.userId, userId)),
        ),
      ),
    );
}
export function expireReservation(db: LobeChatDatabase, userId: string, lost = false) {
  return db
    .update(outbox)
    .set({
      nextAt: new Date(0),
      ...(lost && { handoff: sql`jsonb_set(${outbox.handoff},'{phase}','"preparing"')` }),
    })
    .where(and(eq(outbox.kind, 'admission'), eq(actor, userId)));
}
