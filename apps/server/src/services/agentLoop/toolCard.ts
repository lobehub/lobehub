import { PLUGIN_SCHEMA_SEPARATOR } from '@lobechat/const';
import type { ChatToolPayload, ToolIntervention } from '@lobechat/types';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { link, toolCardId } from '@/database/models/agentTurn/messageLinks';
import { agentOperations, messagePlugins, messages } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';
import { ProposalSchema, type Receipt } from '@/server/modules/AgentLoop/proto/action_pb';
import type { ModelMessage } from '@/server/modules/AgentLoop/proto/loop_pb';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { StoredAction } from './actionState';
import { summarizeAttempts } from './attempts';
import { registerBuiltinWorks } from './builtinWork';
import { records } from './execution';
import { type Executed, readTool } from './execution/toolRequests';
import { decode, fenced, type LockedTurn } from './state';
import { toolDisplay } from './toolHistory';
import { writeState } from './transaction';

export const pendingAck = (actionId: string) =>
  JSON.stringify({
    actionId,
    state: 'pending_approval',
    executed: false,
    instruction: '可继续独立工作，等待本动作的后续通知。',
  });
export function toolType(tool?: ToolDefinition): ChatToolPayload['type'] {
  return (tool?.sourceType || 'default') as ChatToolPayload['type'];
}
export function toolSource(tool?: ToolDefinition): ChatToolPayload['source'] {
  if (!tool) return;
  const source = tool.scopes[1] || tool.scopes[0];
  if (['builtin', 'client', 'composio', 'mcp', 'lobehubSkill'].includes(source))
    return source as ChatToolPayload['source'];
  if (tool.executor === 'mcp') return 'mcp';
  if (tool.executor === 'browser') return 'client';
  if (tool.executor === 'adapter') return 'builtin';
}
function cardLink(action: StoredAction) {
  const p = decode(ProposalSchema, action.proposal);
  return {
    actionId: action.id,
    dispatchId: action.dispatchId,
    originTurn: action.originTurn,
    ownerTurn: action.ownerTurn,
    version: action.version,
    status: action.status,
    toolName: p.call?.name,
    iterationNo: p.iterationNo,
    attemptId: p.attemptId,
    waitInTurn: action.waitInTurn,
    executor: action.executor,
    ...(action.executor === 'device' && action.dispatchedAt && { dispatched: true }),
    registrationId: action.registrationId,
    registrationDigest: action.registrationDigest,
    deadlineMs: Number(p.deadlineMs),
    resourceVersion: action.resourceVersion ?? undefined,
  };
}

/** The page of a share visitor answers calls the way it does for the previous
 * engine: it names the calls of one answer as a batch. The creator's page reads
 * its requests from this engine and needs no batch. */
export const reviewBatch = (turn: LockedTurn, action: Pick<StoredAction, 'proposal'>) =>
  turn.state.agentShare
    ? `${turn.row.id}:${decode(ProposalSchema, action.proposal).iterationNo}`
    : undefined;

/** What a decision writes on its card besides the state of the call. */
type CardDecision = {
  answer?: { content: string; skipped?: boolean; state?: Record<string, unknown> };
  arguments?: string;
  text?: string;
};

function cardWhere(
  turn: LockedTurn,
  action: Pick<StoredAction, 'id' | 'originTurn' | 'dispatchId'>,
) {
  const { row } = turn;
  return and(
    eq(messages.id, toolCardId(action.id)),
    eq(messages.role, 'tool'),
    eq(messages.topicId, row.topicId!),
    eq(messages.agentId, row.agentId!),
    sql`${messages.workspaceId} IS NOT DISTINCT FROM ${row.workspaceId}`,
    sql`${messages.threadId} IS NOT DISTINCT FROM ${row.threadId}`,
    row.workspaceId ? undefined : eq(messages.userId, row.userId),
    sql`${messages.metadata}->'loopAction'->>'dispatchId'=${action.dispatchId}`,
    notTrashed(messages.isDeleted),
  );
}

/** A call can name a tool that was never offered or is no longer available. */
export function toolIdentity(name: string, tool?: Pick<ToolDefinition, 'apiName' | 'namespace'>) {
  if (tool) return { identifier: tool.namespace, apiName: tool.apiName };
  const [identifier, apiName] = name.split(PLUGIN_SCHEMA_SEPARATOR);
  return { identifier, apiName: apiName || name };
}

export async function openToolCard(turn: LockedTurn, action: StoredAction, tool?: ToolDefinition) {
  const { row, state, db } = turn;
  if (!row.topicId || state.external || state.accessRevoked) return;
  const p = decode(ProposalSchema, action.proposal);
  if (!p.call || (tool && p.call.name !== tool.name) || row.id !== action.ownerTurn) fenced();
  const id = toolCardId(action.id);
  const [prior] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(cardWhere(turn, action));
  if (prior) return;
  if (action.originTurn !== row.id) fenced();
  const pending = action.status === 'pending';
  const denied = action.status === 'limited' || action.status === 'rejected';
  const intervention: ToolIntervention | undefined =
    (pending || denied) && !action.blockedError
      ? {
          batchId: reviewBatch(turn, action),
          engine: 'go-v1',
          operationId: row.id,
          runtimeType: 'server',
          status: pending ? 'pending' : 'rejected',
          rejectedReason:
            action.blockedReason ??
            (action.status === 'limited' ? 'tool_call_budget_exceeded' : undefined),
        }
      : undefined;
  const parentId = state.tailMessageId ?? state.activeAssistantId ?? state.assistantMessageId;
  const createdAt = new Date();
  await db.insert(messages).values({
    id,
    agentId: row.agentId,
    groupId: row.chatGroupId,
    topicId: row.topicId,
    threadId: row.threadId,
    userId: row.userId,
    workspaceId: row.workspaceId,
    role: 'tool',
    parentId,
    createdAt,
    content: action.blockedContent ?? '',
    metadata: {
      operationId: row.id,
      loopAction: cardLink(action),
      loopLink: link({
        turnId: row.id,
        iterationNo: p.iterationNo,
        logicalId: action.id + '/' + action.version,
      }),
      ...(pending && { loopAck: pendingAck(action.id) }),
      ...(denied && { toolExecutionTimeMs: 0, toolResultSuccess: false, toolResultStop: false }),
    },
  });
  await db.insert(messagePlugins).values({
    id,
    toolCallId: p.call.id,
    ...toolIdentity(p.call.name, tool),
    arguments: p.call.argumentsJson,
    error: action.blockedError,
    type: toolType(tool),
    userId: row.userId,
    workspaceId: row.workspaceId,
    intervention,
  });
  await writeState(turn, { ...turn.state, tailMessageId: id });
}

export async function closeToolCard(
  turn: LockedTurn,
  action: StoredAction,
  decision?: CardDecision,
) {
  if (!turn.row.topicId || turn.state.accessRevoked) return;
  const { db } = turn;
  const [card] = await db
    .update(messages)
    .set({
      content: action.blockedContent,
      updatedAt: new Date(),
      metadata: sql`coalesce(${messages.metadata},'{}'::jsonb)||${JSON.stringify({
        // An approval continues. Every other decision or expiry is final.
        loopAction: {
          ...cardLink(action),
          ...(action.status !== 'approved' && { closedAtMs: Date.now() }),
        },
        loopDecision: decision,
      })}::jsonb`,
    })
    .where(
      and(
        cardWhere(turn, action),
        sql`coalesce((${messages.metadata}#>>'{loopAction,version}')::int,0)<${action.version}`,
      ),
    )
    .returning({ id: messages.id });
  if (!card) {
    if (decision) fenced();
    return;
  }
  // A call that nobody has to answer has no request to close, and one that
  // started keeps its approval.
  const waiting = sql`${messagePlugins.intervention}->>'status'='pending'`;
  const unanswered = !['approved', 'rejected', 'cancelled'].includes(action.status);
  const answer = decision?.answer;
  const status =
    action.status === 'approved' || (answer && !answer.skipped)
      ? 'approved'
      : action.status === 'rejected'
        ? 'rejected'
        : 'aborted';
  const ended = status === 'aborted' && (unanswered || !turn.state.stopRequested);
  await db
    .update(messagePlugins)
    .set({
      ...(answer?.state && { state: answer.state }),
      ...(decision?.arguments && { arguments: decision.arguments }),
      intervention: {
        batchId: reviewBatch(turn, action),
        engine: 'go-v1',
        operationId: action.originTurn,
        status,
        runtimeType: 'server',
        skipped: answer?.skipped,
        rejectedReason: ended ? 'session_ended' : decision?.text,
      },
    })
    .where(and(eq(messagePlugins.id, card.id), unanswered ? waiting : undefined));
  if (action.blockedError)
    await db
      .update(messagePlugins)
      .set({ error: action.blockedError })
      .where(eq(messagePlugins.id, card.id));
}

export async function finishToolCard(
  turn: LockedTurn,
  action: StoredAction,
  receipt: Receipt,
  hasApp = false,
) {
  const { db, row, state } = turn;
  if (state.external || state.accessRevoked || !row.topicId) return;
  const p = decode(ProposalSchema, action.proposal);
  if (!p.call || receipt.actionId !== action.id || receipt.dispatchId !== action.dispatchId)
    fenced();
  const display = toolDisplay(receipt.resultJson);
  const raw = JSON.parse(receipt.resultJson);
  const elapsed = Number(receipt.finishedAtMs - receipt.startedAtMs);
  const duration = typeof raw?.executionTime === 'number' ? raw.executionTime : elapsed;
  const fields = {
    loopAction: { ...cardLink(action), closedAtMs: Date.now() },
    toolExecutionTimeMs: Math.max(0, duration),
    toolResultSuccess: receipt.status === 'completed' && raw?.success !== false,
    toolResultStop: raw?.stop === true,
    toolWorkRegistration: action.work?.intent,
  };
  const [card] = await db
    .update(messages)
    .set({
      content: display.content,
      metadata: sql`coalesce(${messages.metadata},'{}'::jsonb)||${JSON.stringify(fields)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(
      and(
        cardWhere(turn, action),
        sql`coalesce((${messages.metadata}#>>'{loopAction,version}')::int,0)<${action.version}`,
      ),
    )
    .returning({ id: messages.id });
  if (!card) {
    const [old] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(cardWhere(turn, action));
    if (!old && state.phase !== 'committed') fenced();
    return;
  }
  await db
    .update(messagePlugins)
    .set({
      error: display.error,
      state: hasApp ? { ...display.state, loopMcpApp: true } : display.state,
    })
    .where(and(eq(messagePlugins.id, card.id), eq(messagePlugins.toolCallId, p.call.id)));
  if (action.work)
    await registerBuiltinWorks(
      turn,
      new Map([[action.id, { id: card.id, toolCallId: p.call.id }]]),
      await summarizeAttempts(turn),
    );
  if (state.phase !== 'committed') {
    const now = new Date();
    const executed = (await records(db, row.id).get<Executed>('context', 'executed'))?.data;
    await db
      .update(agentOperations)
      .set({
        updatedAt: now,
        toolCalls: executed?.calls,
        stepCount: (state.completedIteration ?? 0) + (executed?.batches ?? 0),
      })
      .where(eq(agentOperations.id, row.id));
    await writeState(turn, { ...turn.state, lastHeartbeatMs: now.getTime() });
  }
}

/** The card starts with the acknowledgement for a pending call. A turn that
 * waited, or a decision that came quickly, gave the model the result instead.
 * Later turns must repeat what this model actually received. */
export async function settleAcknowledgements(turn: LockedTurn, inputs: ModelMessage[]) {
  const direct = inputs.flatMap((message) => {
    const [id, version, extra] = message.id.split('/');
    // Only the first version of a call is ever pending.
    return message.role === 'tool' && !extra && Number(version) > 1 ? [toolCardId(id)] : [];
  });
  if (!direct.length || !turn.row.topicId) return;
  await turn.db
    .update(messages)
    .set({ metadata: sql`${messages.metadata}-'loopAck'` })
    .where(
      and(
        inArray(messages.id, direct),
        eq(messages.topicId, turn.row.topicId),
        eq(messages.role, 'tool'),
        sql`${messages.metadata} ? 'loopAck'`,
      ),
    );
}

// The original card was updated when the receipt was accepted. This read
// verifies the association before storing a notification anchor.
export async function projectNotification(turn: LockedTurn, message: ModelMessage) {
  const [id, version, extra] = message.id.split('/');
  if (!id || !version || extra) fenced();
  const action = await readTool(turn.db, turn.row.id, id);
  if (
    !action ||
    action.version !== Number(version) ||
    decode(ProposalSchema, action.proposal).call?.name !== message.name
  )
    fenced();
}
