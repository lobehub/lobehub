import { type Cost, type Usage, UsageCounter } from '@lobechat/agent-runtime';
import type { ModelUsage } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { agentOperations as operations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import type { ModelResult } from '@/server/modules/AgentLoop/proto/loop_pb';

import type { summarizeAttempts } from './attempts';
import type { listTurnTools } from './execution/toolRequests';
import { decode, invalid, type LockedTurn } from './state';

type Evidence = Awaited<ReturnType<typeof summarizeAttempts>>;
type Tools = Awaited<ReturnType<typeof listTurnTools>>;
type Subject = Pick<LockedTurn['row'], 'id' | 'userId' | 'topicId' | 'workspaceId'>;
type Scalar = {
  llmCalls: number;
  toolCalls: number;
  totalCost: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
};
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const toolsSchema = z.object({
  byTool: z.array(
    z.object({ calls: counter, errors: counter, name: z.string().min(1), totalTimeMs: counter }),
  ),
  totalCalls: counter,
  totalTimeMs: counter,
});

function toolUsage(records: Tools, result: ModelResult) {
  const counts = new Map<string, Usage['tools']['byTool'][number]>();
  const batches = new Set<string>();
  let totalCalls = 0,
    totalTimeMs = 0;
  for (const action of records) {
    if (!action.receipt) continue;
    const r = decode(ReceiptSchema, action.receipt);
    const name = decode(ProposalSchema, action.proposal).call?.name;
    if (!name || ['expired', 'rejected'].includes(r.status)) continue;
    const value = counts.get(name) ?? { name, calls: 0, errors: 0, totalTimeMs: 0 };
    const elapsed = Math.max(0, Number(r.finishedAtMs - r.startedAtMs));
    if (!Number.isSafeInteger(elapsed)) invalid();
    totalTimeMs += elapsed;
    value.totalTimeMs += elapsed;
    totalCalls++;
    value.calls++;
    if (r.status !== 'completed') value.errors++;
    counts.set(name, value);
    batches.add(action.registrationId);
  }
  const tools = { byTool: [...counts.values()], totalCalls, totalTimeMs };
  if (result.toolUsageJson) {
    const fromWorker = toolsSchema.parse(JSON.parse(result.toolUsageJson));
    // A cancellation may have left a durable receipt unconsumed. A late
    // delivery cannot replace or double-count a previously accepted result.
    if (
      fromWorker.totalCalls === totalCalls &&
      fromWorker.byTool.length === counts.size &&
      fromWorker.byTool.every(
        (v) =>
          v.calls === counts.get(v.name)?.calls &&
          v.errors === counts.get(v.name)?.errors &&
          v.totalTimeMs === counts.get(v.name)?.totalTimeMs,
      ) &&
      fromWorker.totalTimeMs === totalTimeMs
    )
      return { tools: fromWorker, batches: batches.size };
  }
  return { tools, batches: batches.size };
}

export function accumulateModels(
  attempts: Iterable<{ model: string; provider: string; usage: ModelUsage | null }>,
) {
  const cost: Cost = {
    calculatedAt: new Date().toISOString(),
    currency: 'USD',
    llm: { currency: 'USD', byModel: [], total: 0 },
    tools: { currency: 'USD', byTool: [], total: 0 },
    total: 0,
  };
  let stats: { cost?: Cost; usage?: Usage } = { cost };
  for (const attempt of attempts) {
    stats = UsageCounter.accumulateLLM({
      ...stats,
      model: attempt.model,
      provider: attempt.provider,
      modelUsage: attempt.usage ?? {},
    });
  }
  return stats;
}

export function ownUsage(
  turn: LockedTurn,
  result: ModelResult,
  evidence: Evidence | undefined,
  records: Tools,
  usage: ModelUsage | undefined,
  external?: { llmCalls: number; toolCalls: number; stepCount: number },
) {
  const { row, state } = turn;
  const { tools, batches } = toolUsage(records, result);
  const attempts = [...(evidence?.attempts.values() ?? [])];
  const llmCalls =
    external?.llmCalls ??
    (attempts.length || result.runs.length || (state.phase === 'dispatched' ? 1 : 0));
  let stats = accumulateModels(attempts);
  if (!stats.usage)
    stats = UsageCounter.accumulateLLM({
      ...stats,
      model: row.model ?? '',
      provider: row.provider ?? '',
      modelUsage: usage ?? {},
      apiCallsDelta: llmCalls,
    });
  const local = stats.usage!;
  local.llm.processingTimeMs = attempts.reduce(
    (n, a) => n + Math.max(0, (a.completedAt ?? a.createdAt).getTime() - a.createdAt.getTime()),
    0,
  );
  local.humanInteraction.approvalRequests = records.filter(
    (r) => r.originTurn === row.id && r.approvalRequired,
  ).length;
  local.humanInteraction.totalWaitingTimeMs = state.waitDurationMs ?? 0;
  local.tools = external ? { byTool: [], totalTimeMs: 0, totalCalls: external.toolCalls } : tools;
  const iteration = Math.max(
    state.completedIteration ?? 0,
    ...result.runs.map((r) => r.iterationNo),
    ...attempts.map((a) => a.iterationNo),
  );
  return { usage: local, cost: stats.cost!, stepCount: external?.stepCount ?? iteration + batches };
}

function scalar(usage: Usage, cost: Cost): Scalar {
  const { tokens, apiCalls } = usage.llm;
  return {
    llmCalls: apiCalls,
    toolCalls: usage.tools.totalCalls,
    totalCost: cost.total,
    totalInputTokens: tokens.input,
    totalOutputTokens: tokens.output,
    totalTokens: tokens.total,
  };
}

// Descendants have already rolled up their own children. Joining the full
// subtree here would count grandchildren twice. Approval continuations are
// independent work even if a business link points back at this operation.
export async function rollup(db: LobeChatDatabase, row: Subject, usage: Usage, cost: Cost) {
  const totals = scalar(usage, cost);
  const children = await db
    .select({
      llmCalls: operations.llmCalls,
      toolCalls: operations.toolCalls,
      totalCost: operations.totalCost,
      totalInputTokens: operations.totalInputTokens,
      totalOutputTokens: operations.totalOutputTokens,
      totalTokens: operations.totalTokens,
    })
    .from(operations)
    .where(
      and(
        eq(operations.parentOperationId, row.id),
        sql`${operations.workspaceId} IS NOT DISTINCT FROM ${row.workspaceId}`,
        sql`${operations.topicId} IS NOT DISTINCT FROM ${row.topicId}`,
        row.workspaceId ? undefined : eq(operations.userId, row.userId),
        sql`not coalesce(jsonb_exists(${operations.metadata}->'loop','originActionId'),false)`,
      ),
    );
  for (const child of children)
    for (const field of Object.keys(totals) as (keyof Scalar)[])
      totals[field] += Number(child[field] ?? 0);
  return totals;
}

export async function reconcileParents(db: LobeChatDatabase, turnId: string) {
  const visited = new Set<string>();
  let id: string | null = turnId;
  while (id && !visited.has(id) && visited.size <= 8) {
    visited.add(id);
    const current: string = id;
    id = await db.transaction(async (tx) => {
      const [child] = await tx
        .select({
          parent: operations.parentOperationId,
          topicId: operations.topicId,
          userId: operations.userId,
          workspaceId: operations.workspaceId,
          metadata: operations.metadata,
        })
        .from(operations)
        .where(eq(operations.id, current));
      if (
        !child?.parent ||
        !child.topicId ||
        (child.metadata?.loop as { originActionId?: string })?.originActionId
      )
        return null;
      const [parent] = await tx
        .select({
          id: operations.id,
          topicId: operations.topicId,
          workspaceId: operations.workspaceId,
          userId: operations.userId,
          usage: operations.usage,
          cost: operations.cost,
          completedAt: operations.completedAt,
          metadata: operations.metadata,
        })
        .from(operations)
        .where(
          and(
            eq(operations.id, child.parent),
            eq(operations.topicId, child.topicId),
            child.workspaceId
              ? eq(operations.workspaceId, child.workspaceId)
              : and(eq(operations.userId, child.userId), sql`${operations.workspaceId} is null`),
          ),
        )
        .for('update');
      if (!parent?.completedAt || !parent.metadata?.loop || !parent.usage?.llm || !parent.cost?.llm)
        return null;
      const totals = await rollup(
        tx as unknown as LobeChatDatabase,
        parent,
        parent.usage as unknown as Usage,
        parent.cost as unknown as Cost,
      );
      await tx
        .update(operations)
        .set({ ...totals, updatedAt: operations.updatedAt })
        .where(
          and(
            eq(operations.id, parent.id),
            sql`(${operations.llmCalls},${operations.toolCalls},${operations.totalCost},${operations.totalInputTokens},${operations.totalOutputTokens},${operations.totalTokens}) IS DISTINCT FROM (${totals.llmCalls}::int,${totals.toolCalls}::int,${totals.totalCost}::numeric,${totals.totalInputTokens}::bigint,${totals.totalOutputTokens}::bigint,${totals.totalTokens}::bigint)`,
          ),
        );
      return parent.id;
    });
  }
}
