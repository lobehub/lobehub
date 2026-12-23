import { create } from '@bufbuild/protobuf';
import { LOADING_FLAT } from '@lobechat/const';
import { isRecord } from '@lobechat/utils/object';

import { type ModelMessage, ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import type { readSelectedHistory } from './spineRows';
import { toolImages } from './toolMedia';

function object(content: string) {
  try {
    const value: unknown = JSON.parse(content);
    if (isRecord(value)) return value;
  } catch {
    // Some executors return text, including an empty successful result.
  }
}

/** Called only at receipt ingestion. Model input is already plain text, and
 * must never pass through this function again even when it looks like JSON. */
export function toolDisplay(content: string, status?: string) {
  const value = object(content);
  const acknowledgement =
    value?.executed === false &&
    typeof value.actionId === 'string' &&
    (value.state === 'pending_approval' || value.status === 'pending_approval');
  const state = isRecord(value?.state) ? value.state : {};
  const body =
    value && 'content' in value
      ? value.content
      : value && ('state' in value || 'error' in value || 'success' in value)
        ? ''
        : content;
  return {
    ack: acknowledgement ? content : undefined,
    content:
      acknowledgement || body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body),
    error: value?.error ?? null,
    state: {
      ...state,
      status:
        status ??
        (acknowledgement ? 'pending_approval' : value?.success === false ? 'failed' : 'completed'),
    },
  };
}

type Selection = Awaited<ReturnType<typeof readSelectedHistory>>['rows'];

/** The original acknowledgement is an opaque string. JSONB reorders object
 * keys, so reserializing an object here would invalidate a cached prefix. */
export function initialToolContent(content: string, metadata: unknown) {
  return isRecord(metadata) && typeof metadata.loopAck === 'string' ? metadata.loopAck : content;
}

type Receiver = { id: string; startedAt?: Date | null };
type Event = { message: ModelMessage; ownerTurn: string; closedAtMs: number };

const settled = new Set(['cancelled', 'completed', 'expired', 'failed', 'rejected', 'unknown']);

/** The late outcome of a call which the model has only seen as pending. */
function lateOutcome(row: Selection[number], message: ModelMessage) {
  const metadata = row.metadata;
  const action = isRecord(metadata) ? metadata.loopAction : undefined;
  if (
    !isRecord(action) ||
    typeof action.actionId !== 'string' ||
    typeof action.version !== 'number' ||
    typeof action.ownerTurn !== 'string' ||
    typeof action.toolName !== 'string' ||
    !message.toolCallId
  )
    return;
  const id = action.actionId + '/' + action.version;
  return {
    key: action.ownerTurn + '/event:' + id,
    settled: typeof action.status === 'string' && settled.has(action.status),
    ownerTurn: action.ownerTurn,
    closedAtMs: typeof action.closedAtMs === 'number' ? action.closedAtMs : 0,
    message: create(ModelMessageSchema, {
      id,
      role: 'user',
      name: action.toolName,
      content:
        'Tool update for ' +
        action.toolName +
        ' (' +
        message.toolCallId +
        '): ' +
        (row.content ?? ''),
      parts: toolImages(row.images, message.id),
    }),
  };
}

function notifications(metadata: unknown): string[] {
  if (!isRecord(metadata) || !metadata.loopNotifications) return [];
  const link = metadata.loopLink;
  if (!isRecord(link) || typeof link.turnId !== 'string' || !Array.isArray(link.ids)) return [];
  return link.ids.flatMap((id) =>
    typeof id === 'string' && id.startsWith('event:') ? [link.turnId + '/' + id] : [],
  );
}

const operationOf = (row?: Selection[number]) =>
  isRecord(row?.metadata) && typeof row.metadata.operationId === 'string'
    ? row.metadata.operationId
    : undefined;

/** The first message of each turn. A message injected into a running turn
 * and a tool result do not start one. An approval continues without a message
 * of its own, so its first answer is the start. */
function turnStarts(rows: Selection) {
  const starts = new Set<string>();
  let operation: string | undefined;
  let open = false;
  for (const row of rows) {
    if (row.role === 'user') {
      if (!open && !(isRecord(row.metadata) && row.metadata.steer === true)) {
        starts.add(row.id);
        open = true;
      }
    } else if (row.role === 'assistant') {
      const next = operationOf(row);
      if (!open && operation && next && next !== operation) starts.add(row.id);
      operation = next ?? operation;
      open = false;
    }
  }
  return starts;
}

/** Rebuild notifications at their original consumption point. The source
 * card and recipient must both be in this authorized history. No execution
 * store or private receipt lookup is needed, including for a collaborator.
 *
 * An outcome which arrived after its turn had ended was not consumed by any
 * request. Report it at the start of the first turn that began afterwards, so
 * every later request repeats it in the same place. The receiver of a decision
 * gets that outcome from its worker and not from here. */
export function replayToolEvents(
  rows: Selection,
  history: ModelMessage[],
  receiver?: Receiver,
): ModelMessage[] {
  const events = new Map<string, ModelMessage>();
  const unread = new Map<string, Event>();
  const consumed = new Set(rows.flatMap((row) => notifications(row.metadata)));
  const starts = turnStarts(rows);
  const result: ModelMessage[] = [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const report = (before?: Date | null) => {
    if (!before) return;
    for (const [key, event] of unread) {
      if (event.closedAtMs > before.getTime() || event.ownerTurn === receiver?.id) continue;
      result.push(event.message);
      unread.delete(key);
    }
  };
  for (const message of history) {
    const row = byId.get(message.id);
    const metadata = row?.metadata;
    if (starts.has(message.id)) report(row?.createdAt);
    if (message.role === 'tool' && row) {
      const ack = isRecord(metadata) && typeof metadata.loopAck === 'string';
      if (!ack) message.parts.push(...toolImages(row.images, message.id));
      const event = ack ? lateOutcome(row, message) : undefined;
      if (event && consumed.has(event.key)) events.set(event.key, event.message);
      else if (event?.settled) unread.set(event.key, event);
    }
    if (message.role === 'assistant') {
      for (const key of notifications(metadata)) {
        const event = events.get(key);
        if (!event) continue;
        result.push(event);
        events.delete(key);
      }
    }
    // Keep the stopped card for the UI, but replay only its consumed events.
    if (
      message.role === 'assistant' &&
      message.content === LOADING_FLAT &&
      isRecord(metadata) &&
      metadata.interruptedMidStream === true &&
      !message.toolCalls.length &&
      !message.parts.length
    )
      continue;
    result.push(message);
  }
  // A continuation starts after the last message, without one of its own.
  if (history.at(-1)?.role !== 'user') report(receiver?.startedAt);
  return result;
}
