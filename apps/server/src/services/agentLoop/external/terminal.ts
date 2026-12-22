import { ModelUsageSchema } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { messageLinks as history } from '@/database/models/agentTurn/messageLinks';
import { messages, topics } from '@/database/schemas';
import type { ModelResult } from '@/server/modules/AgentLoop/proto/loop_pb';

import { fenced, invalid, type LockedTurn } from '../state';

export const externalFinishReason = z.enum(['stop', 'error', 'interrupted']);
export type ExternalFinishReason = z.infer<typeof externalFinishReason>;

export async function externalHead({ state }: LockedTurn) {
  if (!state.external) fenced();
  return state.external;
}
export type ExternalHead = Awaited<ReturnType<typeof externalHead>>;

export function terminalPayload(
  sessionId: string,
  sourceSeq: number,
  finishReason: ExternalFinishReason,
) {
  return {
    success: finishReason === 'stop',
    content: '',
    state: { sessionId, sourceSeq, finishReason },
  };
}

const reply = z
  .object({
    success: z.boolean(),
    content: z.literal(''),
    executionTimeMs: z.number().int().nonnegative().optional(),
    state: z
      .object({
        sessionId: z.string().uuid(),
        sourceSeq: z.number().int().nonnegative(),
        finishReason: externalFinishReason,
      })
      .strict(),
  })
  .strict();
const offline = z
  .object({
    success: z.literal(false),
    content: z.literal('Device offline'),
    executed: z.literal(false),
  })
  .strict();

/** Transport success is not evidence of persistence. The terminal response
 * can only repeat an already sealed, contiguous transcript. */
export async function validateExternalReceipt(
  turn: LockedTurn,
  dispatchId: string,
  status: string,
  resultJson: string,
) {
  const head = await externalHead(turn);
  let value: unknown;
  try {
    value = JSON.parse(resultJson);
  } catch {
    invalid();
  }
  if (!head.producerId && status === 'failed' && offline.safeParse(value).success) return;
  const parsed = reply.safeParse(value);
  if (!parsed.success || !head.finishReason || !head.producerId || head.dispatchId !== dispatchId)
    fenced();
  const { state, success } = parsed.data;
  if (
    state.sessionId !== head.sessionId ||
    state.sourceSeq !== head.committedSeq ||
    state.finishReason !== head.finishReason ||
    success !== (head.finishReason === 'stop') ||
    status !== (success ? 'completed' : 'failed')
  )
    fenced();
}

/** No model output supplied by a worker may overwrite the CLI's transcript.
 * Summaries come solely from the rows this operation actually wrote. */
export async function finishExternal(turn: LockedTurn, result: ModelResult, completed: boolean) {
  const { db, row, state } = turn;
  if (
    result.runs.length ||
    result.outputText ||
    result.usage ||
    result.reasoning ||
    result.actions.length
  )
    invalid();
  const head = await externalHead(turn);
  if (
    completed &&
    (head.finishReason !== 'stop' || !head.committedSeq || result.finishReason !== 'stop')
  )
    fenced();
  const [tail] = await db
    .update(messages)
    .set({
      metadata: sql`coalesce(${messages.metadata},'{}'::jsonb)||jsonb_build_object('loopHistoryRev',${state.historyRev + 1}::integer,'operationId',${row.id}::text)`,
      content: sql`case when ${messages.content}='...' then '' else ${messages.content} end`,
    })
    .where(
      and(
        eq(messages.id, head.assistantId),
        eq(messages.topicId, row.topicId!),
        eq(messages.role, 'assistant'),
      ),
    )
    .returning({ id: messages.id });
  if (completed && !tail) fenced();
  if (completed && head.nativeSessionId) {
    // The execution head may be reclaimed. Keep the native-session binding
    // on the exact branch tail, protected from public metadata edits.
    const continuation = { binding: head.binding, sessionId: head.nativeSessionId };
    const [saved] = await db
      .update(messages)
      .set({
        metadata: sql`jsonb_set(${messages.metadata},'{loopLink,external}',${JSON.stringify(continuation)}::jsonb)`,
      })
      .where(
        and(
          eq(messages.id, head.tailId),
          eq(messages.userId, row.userId),
          eq(messages.topicId, row.topicId!),
          sql`${messages.metadata}->'loopLink'->>'turnId'=${row.id}`,
        ),
      )
      .returning({ id: messages.id });
    if (!saved) fenced();
    // Mirror the native id for existing topic readers. Resume decisions use
    // the immutable tail binding above, including after the user forks.
    await db
      .update(topics)
      .set({
        metadata: sql`jsonb_set(coalesce(${topics.metadata},'{}'::jsonb),'{heteroSessionId}',to_jsonb(${head.nativeSessionId}::text))`,
      })
      .where(eq(topics.id, row.topicId!));
  }
  const records = await db
    .select({
      role: messages.role,
      usage: sql<unknown>`coalesce(${messages.usage},${messages.metadata}->'usage')`,
    })
    .from(history)
    .innerJoin(messages, eq(messages.id, history.messageId))
    .where(and(eq(history.turnId, row.id), eq(messages.topicId, row.topicId!)));
  const totals: Record<string, number> = {};
  let llmCalls = 0,
    toolCalls = 0;
  for (const item of records) {
    if (item.role === 'tool') {
      toolCalls++;
      continue;
    }
    if (item.role !== 'assistant') continue;
    llmCalls++;
    const usage = ModelUsageSchema.safeParse(item.usage);
    if (!usage.success) continue;
    // Device-reported usage is informational. It is never billed as a host
    // model attempt and a device cannot set the amount to charge.
    for (const key of ['totalInputTokens', 'totalOutputTokens', 'totalTokens'] as const) {
      const count = usage.data[key];
      if (count !== undefined && Number.isSafeInteger(count) && count >= 0)
        totals[key] = Math.min(2147483647, (totals[key] ?? 0) + count);
    }
  }
  return {
    llmCalls,
    toolCalls,
    tailId: head.tailId,
    stepCount: head.committedSeq ? head.lastStepIndex + 1 : 0,
    usage: Object.keys(totals).length ? ModelUsageSchema.parse(totals) : undefined,
  };
}
