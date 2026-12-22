import type { LoopContextAttempt } from '@lobechat/types';
import { and, desc, eq, sql } from 'drizzle-orm';

import { modelRequests as attempts } from '@/database/models/agentTurn/modelRequests';
import { waits } from '@/database/models/agentTurn/waits';

import { projectedContext } from './parkedView';
import type { LockedTurn } from './state';

// Fetch bounded metadata only on an explicit panel read. Row numbers are
// per iteration and assigned before LIMIT, even across a recovered epoch.
const visible = 8;
const counter = (value?: number) =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export async function recentAttempts({ db, row, state }: LockedTurn) {
  const rows = await db
    .select({
      attemptId: attempts.attemptId,
      attemptNo: sql<number>`row_number() over (partition by ${attempts.iterationNo}
        order by ${attempts.epoch}, ${attempts.createdAt}, ${attempts.attemptId})`.mapWith(Number),
      disposition: attempts.disposition,
      model: attempts.model,
      provider: attempts.provider,
      iterationNo: attempts.iterationNo,
      sentAtMs: sql<number | null>`${attempts.timing}->>'providerSentAtMs'`.mapWith(Number),
      status: attempts.status,
      usage: attempts.usage,
    })
    .from(attempts)
    .where(eq(attempts.turnId, row.id))
    .orderBy(desc(attempts.epoch), desc(attempts.createdAt), desc(attempts.attemptId))
    .limit(visible + 1);
  const history: LoopContextAttempt[] = rows
    .slice(0, visible)
    .reverse()
    .map((item) => {
      const { attemptNo, attemptId, disposition, model, provider, iterationNo, status, usage } =
        item;
      const result =
        status === 'dispatched'
          ? state.phase === 'committed'
            ? 'unknown'
            : 'reserved'
          : disposition === 'not_sent' || disposition === 'rejected'
            ? disposition
            : status;
      return {
        attemptId,
        attemptNo,
        iterationNo,
        model,
        provider,
        status: result,
        sentAtMs: counter(item.sentAtMs ?? undefined),
        input: counter(usage?.totalInputTokens),
        output: counter(usage?.totalOutputTokens),
        cached: counter(usage?.inputCachedTokens),
        total: counter(usage?.totalTokens),
      };
    });
  return { attempts: history, moreAttempts: rows.length > visible };
}

// A parked turn has no live worker. Leave the private draft and journal in
// PostgreSQL when the owner only needs the last confirmed budget.
export async function parkedContext({ db, row, state }: LockedTurn) {
  const [entry] = await db
    .select({ context: sql<string | null>`${waits.parkedView}->>'context'` })
    .from(waits)
    .where(
      and(
        eq(waits.turnId, row.id),
        eq(waits.epoch, state.epoch),
        eq(waits.deploymentId, state.deploymentId),
        eq(waits.active, true),
      ),
    );
  return projectedContext(entry?.context ?? undefined);
}
