import { isDeepStrictEqual } from 'node:util';

import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { messageLinks } from '@/database/models/agentTurn/messageLinks';
import { actionKey, toolRequests, toolResults } from '@/database/models/agentTurn/toolRequests';
import { agentOperations, messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { type ModelMessage, ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { historyAccess, type HistoryOwner } from './historyAccess';
import { decode, fenced, type LockedTurn, sha256 } from './state';
import { hasApp } from './toolSessions/app';

function object(content: string) {
  try {
    const value: unknown = JSON.parse(content);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return;
  }
}

/** UI fields follow the existing plugin shape. The provider's initial
 * acknowledgement stays paired with its original tool call on replay. */
export function toolDisplay(content: string, status?: string) {
  const value = object(content);
  const ack =
    value?.executed === false &&
    typeof value.actionId === 'string' &&
    typeof value.status === 'string'
      ? { actionId: value.actionId, status: value.status, executed: false }
      : undefined;
  const data = value?.state;
  const state = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const body = value && 'content' in value ? value.content : content;
  return {
    ack,
    content: ack ? '' : typeof body === 'string' ? body : JSON.stringify(body ?? ''),
    error: value?.error ?? null,
    state: {
      ...state,
      status: status ?? ack?.status ?? (value?.success === false ? 'failed' : 'completed'),
    },
  };
}

export function initialToolContent(content: string, metadata: unknown) {
  if (metadata && typeof metadata === 'object' && 'loopAck' in metadata && metadata.loopAck)
    return JSON.stringify(metadata.loopAck);
  return content;
}

async function originalCard(
  { db, row }: LockedTurn,
  origin: string,
  actionId: string,
  callId: string,
) {
  const [original] = await db
    .select({ id: messages.id })
    .from(messageLinks)
    .innerJoin(messages, eq(messages.id, messageLinks.messageId))
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messageLinks.turnId, origin),
        eq(messageLinks.topicId, row.topicId!),
        sql`split_part(${messageLinks.logicalId}, '/', 1) = ${actionId}`,
        eq(messagePlugins.toolCallId, callId),
        eq(messages.userId, row.userId),
        sql`${messages.workspaceId} IS NOT DISTINCT FROM ${row.workspaceId}`,
        sql`${messages.threadId} IS NOT DISTINCT FROM ${row.threadId}`,
        eq(messages.topicId, row.topicId!),
        eq(messages.role, 'tool'),
        notTrashed(messages.isDeleted),
      ),
    )
    .limit(1);
  return original;
}

// A denial or timeout after sealing has no next model notification.
// Update only the visible state, preserving the original provider response
// and any subsequent edits to the tool message.
export async function closeToolCard(
  turn: LockedTurn,
  action: { originTurn: string; id: string; status: string; proposal: string },
) {
  if (!turn.row.topicId || turn.state.accessRevoked) return;
  const call = decode(ProposalSchema, action.proposal).call;
  if (!call) fenced();
  const card = await originalCard(turn, action.originTurn, action.id, call.id);
  if (!card) return;
  await turn.db
    .update(messagePlugins)
    .set({
      state: sql`coalesce(${messagePlugins.state},'{}'::jsonb) || jsonb_build_object('status',${action.status}::text)`,
    })
    .where(eq(messagePlugins.id, card.id));
}

/** The worker supplies a provider-compatible user-role notification after a
 * pending tool has already closed. Resolve the durable action and update its
 * display card. Never create a synthetic user message or a second tool reply. */
export async function projectNotification(turn: LockedTurn, message: ModelMessage) {
  const { db, row } = turn;
  const [actionId, version, extra] = message.id.split('/');
  if (!actionId || !version || extra) fenced();
  const [event] = await db
    .select({
      app: hasApp(),
      origin: toolRequests.originTurn,
      proposal: toolRequests.proposal,
      status: toolRequests.status,
      receipt: toolResults.receipt,
    })
    .from(toolRequests)
    .leftJoin(toolResults, eq(toolRequests.key, toolResults.id))
    .where(
      and(
        eq(toolRequests.ownerTurn, row.id),
        eq(toolRequests.key, actionKey(actionId)),
        eq(toolRequests.version, Number(version)),
      ),
    );
  if (!event) fenced();
  const call = decode(ProposalSchema, event.proposal).call;
  if (!call || call.name !== message.name) fenced();
  const original = await originalCard(turn, event.origin, actionId, call.id);
  // The originating branch may have been deleted. Never recreate it.
  if (!original) return;
  const raw = event.receipt ? decode(ReceiptSchema, event.receipt).resultJson : '';
  const display = toolDisplay(raw, event.status);
  await db
    .update(messagePlugins)
    .set({
      state: event.app ? { ...display.state, loopMcpApp: true } : display.state,
      error: display.error,
    })
    .where(eq(messagePlugins.id, original.id));
  await db
    .update(messages)
    .set({
      content: display.content,
      updatedAt: new Date(),
      metadata: sql`coalesce(${messages.metadata},'{}'::jsonb) || ${JSON.stringify({ loopAck: { actionId, status: 'pending_approval', executed: false } })}::jsonb`,
    })
    .where(eq(messages.id, original.id));
}

/** Recover the original provider-visible result in one batch. Both immediate
 * results and delayed events use the immutable message → turn/action link:
 * metadata is only a read hint. Workspace collaborators keep the visible card
 * but cannot use another member's operation to hydrate a private receipt. */
export async function restoreToolResults(
  db: LobeChatDatabase,
  history: ModelMessage[],
  marked: string[],
  scope: HistoryOwner,
) {
  if (!marked.length) return history;
  const events = await db
    .select({
      anchor: messageLinks.messageId,
      logicalId: messageLinks.logicalId,
      id: toolRequests.id,
      dispatch: toolRequests.dispatchId,
      version: toolRequests.version,
      status: toolRequests.status,
      proposal: toolRequests.proposal,
      receipt: toolResults.receipt,
      receiptId: toolResults.id,
      pluginState: messagePlugins.state,
      pluginError: messagePlugins.error,
    })
    .from(messageLinks)
    .innerJoin(
      agentOperations,
      and(
        eq(agentOperations.id, messageLinks.turnId),
        eq(messageLinks.userId, agentOperations.userId),
        eq(messageLinks.topicId, agentOperations.topicId),
      ),
    )
    .innerJoin(
      toolRequests,
      and(
        eq(toolRequests.ownerTurn, messageLinks.turnId),
        sql`${toolRequests.id}=split_part(regexp_replace(${messageLinks.logicalId},'^event:', ''), '/', 1)`,
      ),
    )
    .leftJoin(messagePlugins, eq(messagePlugins.id, messageLinks.messageId))
    .leftJoin(toolResults, eq(toolRequests.key, toolResults.id))
    .where(and(inArray(messageLinks.messageId, marked), historyAccess(scope)))
    .orderBy(messageLinks.iterationNo, messageLinks.position);
  const anchors = new Map(history.map((message) => [message.id, message]));
  const before = new Map<string, ModelMessage[]>();
  const selected = events.flatMap((event) => {
    const anchor = anchors.get(event.anchor);
    const id = event.id + '/' + event.version;
    const immediate = anchor?.role === 'tool';
    const reuse = immediate && event.logicalId.startsWith(event.id + '/reuse-');
    if (!anchor || (!reuse && event.logicalId !== (immediate ? id : 'event:' + id))) return [];
    const proposal = decode(ProposalSchema, event.proposal);
    const call = proposal.call;
    if (!call || proposal.actionId !== event.id || proposal.dispatchId !== event.dispatch)
      throw new ConnectError('INVALID_TOOL_HISTORY', Code.FailedPrecondition);
    const receipt = event.receipt ? decode(ReceiptSchema, event.receipt) : undefined;
    if (!receipt && event.status === 'completed')
      throw new ConnectError('MISSING_TOOL_RECEIPT', Code.FailedPrecondition);
    if (
      receipt &&
      (receipt.actionId !== event.id ||
        receipt.dispatchId !== event.dispatch ||
        receipt.status !== event.status)
    )
      throw new ConnectError('INVALID_TOOL_RECEIPT', Code.FailedPrecondition);
    if (immediate && (!receipt || (!reuse && call.id !== anchor.toolCallId))) return [];
    return [{ anchor, event, id, immediate, call, value: receipt, receiptId: event.receiptId }];
  });
  for (const { anchor, event, id, immediate, call, value: receipt } of selected) {
    if (receipt && Buffer.from(receipt.resultDigest).toString('hex') !== sha256(receipt.resultJson))
      throw new ConnectError('INVALID_TOOL_RECEIPT', Code.FailedPrecondition);
    if (immediate) {
      if (!receipt) continue;
      const display = toolDisplay(receipt.resultJson);
      // Edits win, including an intentionally cleared result. Never fill an
      // old acknowledgement with a receipt which arrived at a later version.
      if (
        anchor.content === display.content &&
        isDeepStrictEqual(display.state, publicPluginState(event.pluginState)) &&
        isDeepStrictEqual(display.error, event.pluginError)
      )
        anchor.content = receipt.resultJson;
      continue;
    }
    const result = receipt ? JSON.parse(receipt.resultJson) : undefined;
    const entries = before.get(event.anchor) ?? [];
    entries.push(
      create(ModelMessageSchema, {
        id,
        role: 'user',
        name: call.name,
        content: JSON.stringify({
          source: 'runtime',
          actionId: event.id,
          callId: call.id,
          version: event.version,
          status: event.status,
          result,
        }),
      }),
    );
    before.set(event.anchor, entries);
  }
  return history.flatMap((message) => [...(before.get(message.id) ?? []), message]);
}

function publicPluginState(value: unknown) {
  if (value && typeof value === 'object' && 'loopMcpApp' in value && value.loopMcpApp === true) {
    const { loopMcpApp: _, ...rest } = value;
    return rest;
  }
  return value;
}
