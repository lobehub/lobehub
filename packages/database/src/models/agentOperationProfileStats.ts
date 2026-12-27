import type { AgentProfileStats } from '@lobechat/types';
import { and, eq, exists, gte, isNull, sql } from 'drizzle-orm';

import { today } from '@/utils/time';

import { agents } from '../schemas/agent';
import { agentOperations } from '../schemas/agentOperations';
import type { LobeChatDatabase } from '../type';
import { buildWorkspaceWhere } from '../utils/workspace';

/** Aggregates come back as numeric strings (or numbers), and NULL over no rows. */
const toNumber = (value: number | string | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Lifetime figures of one agent for its profile page, plus its daily token totals
 * over the last year, within the caller's data scope.
 *
 * Only root runs count: `persistCompletion` rolls a run's direct children into its
 * own `totalTokens`, so summing children too would count their tokens twice. A
 * delivered task is a root run that ended `done`; its duration is the wall clock
 * minus the time it sat waiting for a person, so one approval left overnight does
 * not read as a nine-hour task. Task time is the median, not the mean: an agent's
 * runs span a two-minute reply to a two-hour PR, and a few long ones would drag a
 * mean far above what a typical task takes. Rows still running, or that never reported usage,
 * keep `totalTokens` NULL and drop out of the sums and means instead of reading 0.
 *
 * `agent_operations` has no visibility column, so the workspace filter alone would let
 * any member read a teammate's private agent. The agent itself must be readable by the
 * caller (same predicate as agent reads: public to members, private to its creator);
 * otherwise it reads as an agent that never ran.
 *
 * `humanWaitingTimeMs` has no production writer yet, so today the median task time is
 * the plain wall clock; it starts excluding approval waits once that field is written.
 */
export const getAgentProfileStats = async (
  db: LobeChatDatabase,
  owner: { userId: string; workspaceId?: string },
  agentId: string,
): Promise<AgentProfileStats> => {
  const agentReadable = exists(
    db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.id, agentId),
          buildWorkspaceWhere(owner, {
            isDeleted: agents.isDeleted,
            userId: agents.userId,
            visibility: agents.visibility,
            workspaceId: agents.workspaceId,
          }),
        ),
      ),
  );
  const scope = and(
    buildWorkspaceWhere(owner, agentOperations),
    agentReadable,
    eq(agentOperations.agentId, agentId),
    isNull(agentOperations.parentOperationId),
  );
  const delivered = sql`${agentOperations.status} = 'done'`;
  const since = today().subtract(1, 'year').startOf('day').toDate();

  const [[summary], daily] = await Promise.all([
    db
      .select({
        avgTokens: sql<
          string | null
        >`avg(${agentOperations.totalTokens}) filter (where ${delivered} and ${agentOperations.totalTokens} is not null)`,
        deliveredTasks: sql<number>`count(*) filter (where ${delivered})`.mapWith(Number),
        medianDurationMs: sql<
          string | null
        >`percentile_cont(0.5) within group (order by greatest(0, extract(epoch from (${agentOperations.completedAt} - ${agentOperations.startedAt})) * 1000 - coalesce(${agentOperations.humanWaitingTimeMs}, 0))) filter (where ${delivered} and ${agentOperations.startedAt} is not null and ${agentOperations.completedAt} is not null)`,
        totalTokens: sql<string | null>`sum(${agentOperations.totalTokens})`,
      })
      .from(agentOperations)
      .where(scope),
    db
      .select({
        date: sql<string>`to_char(${agentOperations.createdAt}, 'YYYY-MM-DD')`.as('stats_date'),
        tokens: sql<string | null>`sum(${agentOperations.totalTokens})`,
      })
      .from(agentOperations)
      .where(and(scope, gte(agentOperations.createdAt, since)))
      .groupBy(sql`stats_date`)
      .orderBy(sql`stats_date`),
  ]);

  const avgTokens = toNumber(summary?.avgTokens);
  const medianDurationMs = toNumber(summary?.medianDurationMs);

  return {
    avgTokens: avgTokens === null ? null : Math.round(avgTokens),
    daily: daily.flatMap(({ date, tokens }) => {
      const value = toNumber(tokens) ?? 0;
      return value > 0 ? [{ date, tokens: value }] : [];
    }),
    deliveredTasks: summary?.deliveredTasks ?? 0,
    medianDurationMs: medianDurationMs === null ? null : Math.round(medianDurationMs),
    totalTokens: toNumber(summary?.totalTokens) ?? 0,
  };
};
