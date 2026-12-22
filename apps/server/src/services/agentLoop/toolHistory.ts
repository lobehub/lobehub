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

/** Rebuild notifications at their original consumption point. The source
 * card and recipient must both be in this authorized history. No execution
 * store or private receipt lookup is needed, including for a collaborator. */
export function replayToolEvents(rows: Selection, history: ModelMessage[]) {
  const events = new Map<string, ModelMessage>();
  const result: ModelMessage[] = [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const message of history) {
    const row = byId.get(message.id);
    const metadata = row?.metadata;
    if (message.role === 'tool' && row) {
      const ack = isRecord(metadata) && typeof metadata.loopAck === 'string';
      if (!ack) message.parts.push(...toolImages(row.images, message.id));
      const action = isRecord(metadata) ? metadata.loopAction : undefined;
      if (
        ack &&
        isRecord(action) &&
        typeof action.actionId === 'string' &&
        typeof action.version === 'number' &&
        typeof action.ownerTurn === 'string' &&
        typeof action.toolName === 'string' &&
        message.toolCallId
      ) {
        const id = action.actionId + '/' + action.version;
        events.set(
          action.ownerTurn + '/event:' + id,
          create(ModelMessageSchema, {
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
        );
      }
    }
    if (message.role === 'assistant' && isRecord(metadata) && metadata.loopNotifications) {
      const link = metadata.loopLink;
      if (isRecord(link) && typeof link.turnId === 'string' && Array.isArray(link.ids)) {
        for (const logicalId of link.ids) {
          if (typeof logicalId !== 'string' || !logicalId.startsWith('event:')) continue;
          const key = link.turnId + '/' + logicalId;
          const event = events.get(key);
          if (!event) continue;
          result.push(event);
          events.delete(key);
        }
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
  return result;
}
