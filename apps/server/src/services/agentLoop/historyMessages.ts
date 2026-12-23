import { create } from '@bufbuild/protobuf';
import { LOADING_FLAT } from '@lobechat/const';
import type { ChatStreamPayload } from '@lobechat/model-runtime';
import type { UIChatMessage } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

import { type ModelMessage, ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import {
  type Material,
  MaterialSchema,
  ToolCallSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';

import { version } from './sources';
import { invalid, sha256 } from './state';
import { initialToolContent } from './toolHistory';

type ProviderMessage = ChatStreamPayload['messages'][number];
type Projected = { message: ProviderMessage; source?: string };

/** Everything of a finished provider message the worker does not interpret:
 * content parts, reasoning and its signature, the model it came from. */
const PROVIDER_FIELDS = 'provider-fields';

const text = (content: ProviderMessage['content']) =>
  typeof content === 'string'
    ? content
    : (content?.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n') ?? '');

/**
 * Carry a finished message through the worker without losing a field. The
 * worker reads the text and the call pairing. `restoreMessage` puts back the
 * exact message the legacy engine produced.
 */
export function carryMessage(message: ProviderMessage, id: string): ModelMessage {
  const { role, content, tool_calls, tool_call_id, name, ...rest } = message;
  // Activated tools are placed again from the authorized plan of this turn.
  const {
    toolsAdded: _added,
    toolActivationPlan: _plan,
    ...fields
  } = rest as Record<string, unknown>;
  const structured = typeof content !== 'string';
  const signed = tool_calls?.some((call) => 'thoughtSignature' in call && call.thoughtSignature);
  const extras = {
    ...fields,
    ...(structured && { content }),
    ...(signed && { tool_calls }),
  };
  return create(ModelMessageSchema, {
    content: text(content),
    id,
    name: name ?? '',
    parts: Object.keys(extras).length
      ? [{ id, kind: PROVIDER_FIELDS, origin: 'history', text: JSON.stringify(extras) }]
      : [],
    role,
    toolCallId: tool_call_id ?? '',
    toolCalls: tool_calls?.map((call, index) =>
      create(ToolCallSchema, {
        argumentsJson: call.function.arguments,
        id: call.id,
        index,
        name: call.function.name,
      }),
    ),
  });
}

export const isCarried = (part: Pick<Material, 'kind'>) => part.kind === PROVIDER_FIELDS;

/** The inverse of `carryMessage`, or nothing for a message of the live turn. */
export function carriedFields(message: ModelMessage): Partial<ProviderMessage> | undefined {
  const part = message.parts.find(isCarried);
  if (!part) return;
  const fields: unknown = JSON.parse(part.text);
  if (!isRecord(fields)) invalid();
  return fields as Partial<ProviderMessage>;
}

/** Whether the finished message holds a picture, a video or a recording. */
export const carriesMedia = (message: ModelMessage) =>
  message.parts.some(
    (part) => isCarried(part) && /"type":"(?:image|video|audio)_url"/.test(part.text),
  );

function withPrefix(prefix: string, content: ProviderMessage['content']) {
  if (!Array.isArray(content)) return prefix + (content ?? '');
  const [first, ...rest] = content;
  return first?.type === 'text'
    ? [{ ...first, text: prefix + first.text }, ...rest]
    : [{ text: prefix, type: 'text' as const }, ...content];
}

type Update = { at: string; message: ProviderMessage; id: string };

/**
 * A tool that outlived its step was answered twice: an acknowledgement where
 * the call was made, then its result where a later step consumed it. Both stay
 * where the model first saw them, or the provider's cached prefix is lost.
 *
 * The bodies come from the finished history, after access checks and trimming.
 */
function toolUpdates(rows: UIChatMessage[], projected: Projected[]) {
  const waiting = new Map<string, Update>();
  const updates: Update[] = [];
  const bodies = new Map(projected.map((item) => [item.source, item.message]));
  for (const row of rows) {
    const metadata = row.metadata as unknown;
    if (!isRecord(metadata)) continue;
    const action = metadata.loopAction;
    const body = bodies.get(row.id);
    if (
      row.role === 'tool' &&
      body?.role === 'tool' &&
      typeof metadata.loopAck === 'string' &&
      isRecord(action) &&
      typeof action.actionId === 'string' &&
      typeof action.version === 'number' &&
      typeof action.ownerTurn === 'string' &&
      typeof action.toolName === 'string'
    ) {
      const id = action.actionId + '/' + action.version;
      const prefix = `Tool update for ${action.toolName} (${body.tool_call_id}): `;
      waiting.set(action.ownerTurn + '/event:' + id, {
        at: '',
        id,
        message: {
          content: withPrefix(prefix, body.content),
          name: action.toolName,
          role: 'user',
        },
      });
    }
    const link = metadata.loopLink;
    if (
      row.role !== 'assistant' ||
      !metadata.loopNotifications ||
      !isRecord(link) ||
      typeof link.turnId !== 'string' ||
      !Array.isArray(link.ids)
    )
      continue;
    for (const id of link.ids) {
      const key = link.turnId + '/' + id;
      const update = waiting.get(key);
      if (!update) continue;
      updates.push({ ...update, at: row.id });
      waiting.delete(key);
    }
  }
  return updates;
}

const stoppedBeforeText = (row: UIChatMessage) =>
  row.role === 'assistant' &&
  row.content === LOADING_FLAT &&
  isRecord(row.metadata) &&
  row.metadata.interruptedMidStream === true &&
  !row.tools?.length;

/** Split one finished legacy prompt into its system text and its history. */
export function projectMessages(
  processed: ProviderMessage[],
  sourceIds: (string | undefined)[] = [],
  rows: UIChatMessage[] = [],
) {
  const materials: Material[] = [];
  const projected: Projected[] = [];
  const stopped = new Set(rows.filter(stoppedBeforeText).map((row) => row.id));
  for (const [index, message] of processed.entries()) {
    if (message.role === 'system') {
      const value = {
        id: 'system',
        kind: 'system',
        origin: 'messages-engine',
        required: true,
        text: text(message.content),
      };
      materials.push(create(MaterialSchema, { ...value, version: version(value) }));
      continue;
    }
    const source = sourceIds[index];
    if (source && stopped.has(source)) continue;
    projected.push({ message, source });
  }

  const order = new Map(rows.map((row, index) => [row.id, index]));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const updates = toolUpdates(rows, projected);
  const messages: ModelMessage[] = [];
  const place = (limit: number) => {
    while (updates.length && (order.get(updates[0].at) ?? 0) <= limit) {
      const { message, id } = updates.shift()!;
      messages.push(carryMessage(message, id));
    }
  };
  for (const [index, { message, source }] of projected.entries()) {
    const row = source ? byId.get(source) : undefined;
    // The row that consumed an update may itself have been dropped, so place
    // it before the first later row that survived.
    if (row) place(order.get(row.id)!);
    const content =
      message.role === 'tool' && row
        ? initialToolContent('', row.metadata) || message.content
        : message.content;
    messages.push(
      carryMessage(
        { ...message, content } as ProviderMessage,
        source ?? `context:${index}:${sha256(text(message.content)).slice(0, 12)}`,
      ),
    );
  }
  place(Number.POSITIVE_INFINITY);
  return { materials, messages };
}
