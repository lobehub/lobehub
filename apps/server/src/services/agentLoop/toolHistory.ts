import { create } from '@bufbuild/protobuf';
import { and, eq, inArray, sql } from 'drizzle-orm';

import {
  agentLoopActions,
  agentLoopHistory,
  agentLoopReceipts,
  messagePlugins,
  messages,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { type ModelMessage, ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { decode, fenced, type LockedTurn } from './state';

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

/** The worker supplies a provider-compatible user-role notification after a
 * pending tool has already closed. Resolve the durable action and update its
 * display card. Never create a synthetic user message or a second tool reply. */
export async function projectNotification(turn: LockedTurn, message: ModelMessage) {
  const { db, row } = turn;
  const [actionId, version, extra] = message.id.split('/');
  if (!actionId || !version || extra) fenced();
  const [event] = await db
    .select({
      origin: agentLoopActions.originTurn,
      proposal: agentLoopActions.proposal,
      status: agentLoopActions.status,
      receipt: agentLoopReceipts.receipt,
    })
    .from(agentLoopActions)
    .leftJoin(agentLoopReceipts, eq(agentLoopReceipts.actionId, agentLoopActions.id))
    .where(
      and(
        eq(agentLoopActions.ownerTurn, row.id),
        eq(agentLoopActions.id, actionId),
        eq(agentLoopActions.version, Number(version)),
      ),
    );
  if (!event) fenced();
  const call = decode(ProposalSchema, event.proposal).call;
  if (!call || call.name !== message.name) fenced();
  const [original] = await db
    .select({ id: messages.id })
    .from(agentLoopHistory)
    .innerJoin(messages, eq(messages.id, agentLoopHistory.messageId))
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(agentLoopHistory.turnId, event.origin),
        sql`split_part(${agentLoopHistory.logicalId}, '/', 1) = ${actionId}`,
        eq(messagePlugins.toolCallId, call.id),
        eq(messages.userId, row.userId),
        eq(messages.topicId, row.topicId!),
        eq(messages.role, 'tool'),
        notTrashed(messages.isDeleted),
      ),
    )
    .limit(1);
  // The originating branch may have been deleted. Never recreate it.
  if (!original) return;
  const raw = event.receipt ? decode(ReceiptSchema, event.receipt).resultJson : '';
  const display = toolDisplay(raw, event.status);
  await db
    .update(messagePlugins)
    .set({ state: display.state, error: display.error })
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

/** Restore a runtime event from a verified history link on this exact spine,
 * never from a caller-editable metadata value or a globally scoped call ID. */
export async function restoreNotifications(
  db: LobeChatDatabase,
  history: ModelMessage[],
  marked: string[],
) {
  if (!marked.length) return history;
  const events = await db
    .select({
      anchor: agentLoopHistory.messageId,
      id: agentLoopActions.id,
      version: agentLoopActions.version,
      status: agentLoopActions.status,
      proposal: agentLoopActions.proposal,
      receipt: agentLoopReceipts.receipt,
    })
    .from(agentLoopHistory)
    .innerJoin(
      agentLoopActions,
      and(
        eq(agentLoopActions.ownerTurn, agentLoopHistory.turnId),
        sql`${agentLoopHistory.logicalId} = 'event:' || ${agentLoopActions.id} || '/' || ${agentLoopActions.version}`,
      ),
    )
    .leftJoin(agentLoopReceipts, eq(agentLoopReceipts.actionId, agentLoopActions.id))
    .where(inArray(agentLoopHistory.messageId, marked))
    .orderBy(agentLoopHistory.runNo, agentLoopHistory.logicalId);
  const before = new Map<string, ModelMessage[]>();
  for (const event of events) {
    const call = decode(ProposalSchema, event.proposal).call;
    const result = event.receipt
      ? JSON.parse(decode(ReceiptSchema, event.receipt).resultJson)
      : undefined;
    const id = event.id + '/' + event.version;
    const entries = before.get(event.anchor) ?? [];
    entries.push(
      create(ModelMessageSchema, {
        id,
        role: 'user',
        name: call?.name,
        content: JSON.stringify({
          source: 'runtime',
          actionId: event.id,
          callId: call?.id,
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
