import { create } from '@bufbuild/protobuf';
import { LOADING_FLAT } from '@lobechat/const';
import { type ChatToolPayload, GroundingSearchSchema } from '@lobechat/types';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { link } from '@/database/models/agentTurn/messageLinks';
import { files, messages, messagesFiles } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';
import type { Proposal } from '@/server/modules/AgentLoop/proto/action_pb';
import {
  ModelMessageSchema,
  type ModelResult,
  type RunRecord,
  RunRecordSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import { readOutput } from './attemptOutput';
import { parseUsage, type summarizeAttempts } from './attempts';
import { messageScope } from './spineRows';
import { fenced, invalid, type LockedTurn, sha256 } from './state';
import { policyNotice } from './terminalHistory';
import { projectNotification, settleAcknowledgements, toolSource, toolType } from './toolCard';
import { writeState } from './transaction';

type Evidence = Awaited<ReturnType<typeof summarizeAttempts>>;
function answerId(turn: LockedTurn, n: number) {
  return n === 1
    ? turn.state.assistantMessageId
    : 'msg_' + sha256(JSON.stringify([turn.row.id, 'assistant', n])).slice(0, 18);
}

const answerWhere = (turn: LockedTurn, id: string) =>
  and(
    eq(messages.id, id),
    eq(messages.role, 'assistant'),
    messageScope(turn),
    eq(messages.topicId, turn.row.topicId!),
    eq(messages.agentId, turn.row.agentId!),
    sql`${messages.threadId} IS NOT DISTINCT FROM ${turn.row.threadId}`,
    notTrashed(messages.isDeleted),
  );

/** The previous engine writes corrected arguments into the call itself. The
 * card and every later request then show what was executed. */
export async function correctCall(turn: LockedTurn, { call, iterationNo }: Proposal) {
  const where = answerWhere(turn, answerId(turn, iterationNo));
  const [answer] = await turn.db
    .select({ tools: messages.tools })
    .from(messages)
    .where(where)
    .for('update');
  const tools = answer?.tools as ChatToolPayload[] | null | undefined;
  if (!call || !tools?.some((tool) => tool.id === call.id)) fenced();
  await turn.db
    .update(messages)
    .set({
      tools: tools.map((tool) =>
        tool.id === call.id ? { ...tool, arguments: call.argumentsJson } : tool,
      ),
    })
    .where(where);
}

/** `known` tells that the caller already holds the row of this answer. */
export async function ensureAssistant(turn: LockedTurn, n: number, known = false) {
  const { db, row, state } = turn;
  if (!row.topicId || !n || n > (state.completedIteration ?? 0) + 1) fenced();
  const id = answerId(turn, n);
  if (n > 1 && !known) {
    const found = async () =>
      (
        await db
          .select({ id: messages.id })
          .from(messages)
          .where(and(answerWhere(turn, id), sql`${messages.metadata}->>'operationId'=${row.id}`))
      ).length > 0;
    if (!state.tailMessageId || state.tailMessageId === id) {
      if (!(await found())) fenced();
    } else {
      const inserted = await db
        .insert(messages)
        .values({
          id,
          role: 'assistant',
          parentId: state.tailMessageId,
          userId: row.userId,
          workspaceId: row.workspaceId,
          agentId: row.agentId,
          groupId: row.chatGroupId,
          topicId: row.topicId,
          threadId: row.threadId,
          model: row.model,
          provider: row.provider,
          content: LOADING_FLAT,
          metadata: { operationId: row.id },
        })
        .onConflictDoNothing({ target: messages.id })
        .returning({ id: messages.id });
      if (!inserted.length && !(await found())) fenced();
    }
  }
  if (n > (state.placeholderIteration ?? 1))
    await writeState(turn, { ...state, activeAssistantId: id, placeholderIteration: n });
  return id;
}

function object(raw: string) {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // Reject malformed JSON and non-object payloads with the same RPC error.
  }
  invalid();
}

// The worker supplies a model projection, never message identity, ownership,
// work attribution or permission to associate a file from another workspace.
function annotations(run: RunRecord, stopped: boolean) {
  const value = object(run.metadataJson);
  const fields = [
    'answerSalvagedFromReasoning',
    'executionSite',
    'finishType',
    'isMultimodal',
    'latency',
    'performance',
    'promptCache',
    'tps',
    'ttft',
    'duration',
    'usageEstimated',
  ];
  return {
    ...Object.fromEntries(fields.filter((k) => value[k] !== undefined).map((k) => [k, value[k]])),
    // Merging a successful continuation must clear the previous stop flag.
    interruptedMidStream:
      stopped || run.finishReason === 'interrupted' || value.interruptedMidStream === true,
    ...(run.contextAccountingJson && { contextAccounting: object(run.contextAccountingJson) }),
  };
}

async function attachFiles({ row, db }: LockedTurn, messageId: string, ids: string[]) {
  if (!ids.length) return;
  const unique = [...new Set(ids)];
  const owned = await db
    .select({ id: files.id })
    .from(files)
    .where(
      and(
        inArray(files.id, unique),
        eq(files.userId, row.userId),
        sql`${files.workspaceId} IS NOT DISTINCT FROM ${row.workspaceId}`,
      ),
    );
  if (owned.length !== unique.length) fenced();
  await db
    .insert(messagesFiles)
    .values(
      owned.map(({ id }) => ({
        messageId,
        fileId: id,
        userId: row.userId,
        workspaceId: row.workspaceId,
      })),
    )
    .onConflictDoNothing();
}

export async function saveAssistant(
  turn: LockedTurn,
  run: RunRecord,
  plan: Plan | undefined,
  evidence: Evidence | undefined,
  final?: { error: unknown; work: boolean; reason: string },
) {
  const { row, db, state } = turn;
  const { iterationNo: n, response } = run;
  if (!row.topicId || !response || response.role !== 'assistant' || !n) invalid();
  const attempt = evidence?.attempts.get(run.attemptId);
  if (
    attempt &&
    (attempt.iterationNo !== n ||
      (run.model && attempt.model !== run.model) ||
      (run.provider && attempt.provider !== run.provider))
  )
    fenced();
  const id = answerId(turn, n);
  const lockAnswer = () =>
    db
      .select({
        operationId: sql<string | null>`${messages.metadata}->>'operationId'`,
        attempt: sql<string | null>`${messages.metadata}->'loopLink'->'ids'->>0`,
        turnId: sql<string | null>`${messages.metadata}->'loopLink'->>'turnId'`,
        final: sql<string | null>`${messages.metadata}->>'loopHistoryRev'`,
        parent: messages.parentId,
      })
      .from(messages)
      .where(answerWhere(turn, id))
      .for('update');
  let [existing] = await lockAnswer();
  const known = !!existing && (n === 1 || existing.operationId === row.id);
  await ensureAssistant(turn, n, known);
  if (!known) [existing] = await lockAnswer();
  if (!existing) fenced();
  const logicalId = response.id || run.attemptId || 'assistant:' + n;
  if (existing.turnId) {
    if (existing.attempt !== logicalId || existing.turnId !== row.id) fenced();
    if (!final || existing.final) return id;
  }
  const output = attempt?.hasOutput ? await readOutput(db, row.id, run.attemptId) : undefined;
  const usage = attempt?.usage ?? parseUsage(run.usage);
  const tools: ChatToolPayload[] = response.toolCalls.map((call) => {
    const tool = plan?.tools.find((item) => item.name === call.name);
    return {
      id: call.id,
      apiName: tool?.apiName ?? call.name,
      arguments: call.argumentsJson,
      identifier: tool?.namespace ?? call.name,
      type: toolType(tool),
      source: toolSource(tool),
      thoughtSignature: call.signature || undefined,
    };
  });
  const events = run.inputs.filter((m) => m.role === 'user' && m.name);
  for (const event of events) await projectNotification(turn, event);
  await settleAcknowledgements(turn, run.inputs);
  // Cancellation can close the stream before its final metadata arrives.
  const stopped =
    run.finishReason === 'abort' ||
    !!(final && (state.stopRequested || ['stopped', 'cancelled', 'abort'].includes(final.reason)));
  const metadata = {
    ...usage,
    ...annotations(run, stopped),
    operationId: row.id,
    loopLink: {
      ...link(
        { logicalId, iterationNo: n, turnId: row.id },
        events.map((e) => e.id),
      ),
      attemptId: run.attemptId || undefined,
    },
    ...(events.length > 0 && { loopNotifications: true }),
    ...(final && { loopHistoryRev: state.historyRev + 1 }),
    ...(final?.work && { work: workAnchor(turn) }),
    loopRoute: response.routeRef || plan?.route?.routeRef,
  };
  const reparent =
    !existing.turnId &&
    state.tailMessageId &&
    state.tailMessageId !== id &&
    state.tailMessageId !== existing.parent;
  await db
    .update(messages)
    .set({
      content:
        stopped && !response.content && !response.reasoning && !tools.length && !run.fileIds.length
          ? undefined
          : (output?.content ?? response.content),
      tools: tools.length ? tools : null,
      ...(reparent && { parentId: state.tailMessageId, createdAt: new Date() }),
      reasoning:
        response.reasoning || response.signature || output?.reasoning
          ? {
              content: response.reasoning,
              signature: response.signature || undefined,
              ...output?.reasoning,
            }
          : null,
      search: run.searchJson ? GroundingSearchSchema.parse(object(run.searchJson)) : undefined,
      error: final?.error ?? null,
      model: run.model || row.model,
      provider: run.provider || row.provider,
      metadata: sql`coalesce(${messages.metadata},'{}'::jsonb)||${JSON.stringify(metadata)}::jsonb`,
      usage,
      updatedAt: new Date(),
    })
    .where(answerWhere(turn, id));
  // Ordered parts already place each picture, like the previous engine does.
  if (!output?.content) await attachFiles(turn, id, run.fileIds);
  if (!existing.turnId || n > (turn.state.completedIteration ?? 0))
    await writeState(turn, {
      ...turn.state,
      tailMessageId: id,
      completedIteration: n,
      activeAssistantId: id,
    });
  return id;
}

const workAnchor = ({ row, state }: LockedTurn) => ({
  rootOperationId: state.child?.parentTurn ?? row.id,
  userMessageId: row.appContext?.sourceMessageId,
});

// A Commit only projects the last unfinished answer. Adopted user messages
// and accepted tools already have permanent, individually addressable rows.
export async function persistHistory(
  turn: LockedTurn,
  result: ModelResult,
  plan: Plan | undefined,
  evidence: Evidence | undefined,
  error: unknown,
  usedTools = false,
) {
  const { db, state, row } = turn;
  if (!row.topicId || !row.appContext?.sourceMessageId) return;
  if (state.accessRevoked) {
    await db
      .update(messages)
      .set({ content: '' })
      .where(
        and(
          answerWhere(turn, state.activeAssistantId ?? state.assistantMessageId),
          eq(messages.content, LOADING_FLAT),
        ),
      );
    return;
  }
  const last = result.runs.at(-1);
  const completed = state.completedIteration ?? 0;
  if (last && last.iterationNo < completed) fenced();
  const pendingPlaceholder = (state.placeholderIteration ?? 1) > completed;
  const notice = policyNotice(result.finishReason);
  if (completed && !pendingPlaceholder && (!last || last.iterationNo === completed) && !notice) {
    // Looking for follow-ups saves the answer before it is known to be the last.
    const id = answerId(turn, completed);
    if (usedTools && state.tailMessageId === id && !last?.response?.toolCalls.length)
      await db
        .update(messages)
        .set({
          metadata: sql`coalesce(${messages.metadata},'{}'::jsonb)||${JSON.stringify({ work: workAnchor(turn) })}::jsonb`,
        })
        .where(answerWhere(turn, id));
    return state.tailMessageId;
  }
  // A proposal cut off by policy has no registered tool or durable card.
  // Leave the immutable model response intact for the diagnostic transcript.
  const blocked = !!notice && !!last?.response?.toolCalls.length && !last.actionIds.length;
  const saved = !!completed && last?.iterationNo === completed;
  const run =
    last?.response && last.iterationNo > completed && !blocked
      ? last
      : create(RunRecordSchema, {
          model: last?.model,
          provider: last?.provider,
          contextAccountingJson: saved ? '' : last?.contextAccountingJson,
          attemptId: pendingPlaceholder && !saved ? last?.attemptId || result.attemptId : '',
          iterationNo: Math.max(completed + 1, state.placeholderIteration ?? 1),
          response: create(ModelMessageSchema, {
            role: 'assistant',
            // The result repeats the last answer; a saved one has its own message.
            content: notice ?? (saved ? '' : result.outputText),
            reasoning: saved ? '' : result.reasoning,
          }),
          usage: completed ? undefined : result.usage,
          inputs: saved ? [] : (last?.inputs ?? []),
          metadataJson: saved ? '' : last?.metadataJson,
          searchJson: saved ? '' : last?.searchJson,
          fileIds: saved ? [] : last?.fileIds,
        });
  return saveAssistant(turn, run, plan, evidence, {
    error,
    work: usedTools,
    reason: result.finishReason,
  });
}
