import { and, eq, sql } from 'drizzle-orm';

import type { NewAgentOperation } from '../schemas/agentOperations';
import { agentOperations } from '../schemas/agentOperations';
import type { LobeChatDatabase } from '../type';
import { buildWorkspaceWhere } from '../utils/workspace';

export interface OperationTraceTotals {
  firstTurnMs?: number | null;
  llmCalls?: number | null;
  stepCount?: number | null;
  toolCalls?: number | null;
  totalCost?: number | null;
  totalInputTokens?: number | null;
  totalOutputTokens?: number | null;
  totalTokens?: number | null;
  traceS3Key?: string | null;
}

export interface BackfillTotalsOptions {
  cancelledAfterFinish?: boolean;
}

const COUNTERS = [
  'llmCalls',
  'stepCount',
  'toolCalls',
  'totalCost',
  'totalInputTokens',
  'totalOutputTokens',
  'totalTokens',
] as const;

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export class AgentOperationTotalsModel {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  // Ignores the row's status on purpose: it serves the endings that settle a row
  // without `recordCompletion` (a stop, a lease reclaim, an abandonment) and a
  // late finish that `recordCompletion` refused.
  async backfill(
    operationId: string,
    totals: OperationTraceTotals,
    options: BackfillTotalsOptions = {},
  ): Promise<boolean> {
    const updates: Partial<NewAgentOperation> = {};
    for (const key of COUNTERS) {
      const value = totals[key];
      if (isNumber(value)) (updates as Record<string, number>)[key] = value;
    }
    if (totals.traceS3Key) updates.traceS3Key = totals.traceS3Key;

    const patch: Record<string, unknown> = {};
    if (isNumber(totals.firstTurnMs)) patch.firstTurnMs = Math.max(0, totals.firstTurnMs);
    if (options.cancelledAfterFinish) patch.cancelledAfterFinish = true;
    if (Object.keys(patch).length > 0)
      updates.metadata =
        sql`coalesce(${agentOperations.metadata}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` as never;

    if (Object.keys(updates).length === 0) return false;

    const [row] = await this.db
      .update(agentOperations)
      .set(updates)
      .where(
        and(
          eq(agentOperations.id, operationId),
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            agentOperations,
          ),
        ),
      )
      .returning({ id: agentOperations.id });
    return Boolean(row);
  }
}
