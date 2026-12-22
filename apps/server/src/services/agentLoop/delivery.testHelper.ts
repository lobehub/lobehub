import { eq } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { runtimeFixture } from './runtime.testHelper';
import type { Work } from './work';

function scheduled() {
  return Array.from(runtimeFixture.scheduled, ([key, entry]) => {
    const work = JSON.parse(Buffer.from(entry.payload).toString()) as Work;
    return { key, entry, work };
  });
}

export function deliveries(turnId: string) {
  return scheduled()
    .filter(({ work }) => work.turnId === turnId)
    .map(({ work }) => work);
}
export function reservations(userId: string) {
  return scheduled().flatMap(({ work }) =>
    work.kind === 'admission' &&
    work.handoff?.kind === 'reservation' &&
    work.handoff.userId === userId
      ? [{ ...work.handoff, turnId: work.turnId }]
      : [],
  );
}

export async function clearDeliveries(db: LobeChatDatabase, userId: string) {
  const operations = await db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(eq(agentOperations.userId, userId));
  const turns = new Set([
    ...operations.map((row) => row.id),
    ...reservations(userId).map((r) => r.turnId),
  ]);
  for (const { key, work } of scheduled())
    if (turns.has(work.turnId)) runtimeFixture.scheduled.delete(key);
}
export function expireReservation(userId: string) {
  for (const { entry, work } of scheduled()) {
    if (work.kind === 'admission' && work.userId === userId) entry.dueAtMs = 0n;
  }
}
