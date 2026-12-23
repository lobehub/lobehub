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

type Update = { at?: string; message: ProviderMessage; id: string };
type LateUpdate = Update & { closedAtMs: number; ownerTurn: string };

/** The turn a history is built for. */
export type Receiver = { id: string; startedAt?: Date | null };

const settled = new Set(['cancelled', 'completed', 'expired', 'failed', 'rejected', 'unknown']);

/** The late updates which a reply took in, as `turn/event:action/version`. */
function consumedUpdates({ metadata, role }: UIChatMessage) {
  const fields = metadata as unknown;
  if (role !== 'assistant' || !isRecord(fields) || !fields.loopNotifications) return [];
  const link = fields.loopLink;
  if (!isRecord(link) || typeof link.turnId !== 'string' || !Array.isArray(link.ids)) return [];
  return link.ids.map((id) => `${link.turnId}/${id}`);
}

/** The first message of each turn. A message injected into a running turn and
 * a tool result do not start one. An approval continues without a message of
 * its own, so its first answer is the start. */
function turnStarts(rows: UIChatMessage[]) {
  const starts = new Set<string>();
  let operation: unknown;
  let open = false;
  for (const { id, metadata, role } of rows) {
    const fields = (metadata ?? {}) as Record<string, unknown>;
    if (role === 'user') {
      if (open || fields.steer === true) continue;
      starts.add(id);
      open = true;
    } else if (role === 'assistant') {
      const next = fields.operationId;
      if (!open && operation && next && next !== operation) starts.add(id);
      operation = next ?? operation;
      open = false;
    }
  }
  return starts;
}

/**
 * A tool that outlived its step was answered twice: an acknowledgement where
 * the call was made, then its result where a later step consumed it. Both stay
 * where the model first saw them, or the provider's cached prefix is lost.
 *
 * An outcome which arrived after its turn had ended was not consumed by any
 * request. It is reported at the start of the first turn that began afterwards,
 * so every later request repeats it in the same place. The receiver of a
 * decision gets that outcome from its worker and not from here.
 *
 * The bodies come from the finished history, after access checks and trimming.
 */
function toolUpdates(rows: UIChatMessage[], projected: Projected[], receiver?: Receiver) {
  const waiting = new Map<string, Update>();
  const unread = new Map<string, LateUpdate>();
  const updates: Update[] = [];
  const bodies = new Map(projected.map((item) => [item.source, item.message]));
  const consumed = new Set(rows.flatMap(consumedUpdates));
  const starts = turnStarts(rows);
  const report = (before: number, at?: string) => {
    for (const [key, { closedAtMs, ownerTurn, ...update }] of unread) {
      if (closedAtMs > before || ownerTurn === receiver?.id) continue;
      updates.push({ ...update, at });
      unread.delete(key);
    }
  };
  for (const row of rows) {
    if (starts.has(row.id)) report(new Date(row.createdAt).getTime(), row.id);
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
      const { ownerTurn, status } = action;
      const id = action.actionId + '/' + action.version;
      const key = ownerTurn + '/event:' + id;
      const prefix = `Tool update for ${action.toolName} (${body.tool_call_id}): `;
      const update: Update = {
        id,
        message: {
          content: withPrefix(prefix, body.content),
          name: action.toolName,
          role: 'user',
        },
      };
      const closedAtMs = typeof action.closedAtMs === 'number' ? action.closedAtMs : 0;
      if (consumed.has(key)) waiting.set(key, update);
      else if (typeof status === 'string' && settled.has(status))
        unread.set(key, { ...update, closedAtMs, ownerTurn });
    }
    for (const key of consumedUpdates(row)) {
      const update = waiting.get(key);
      if (!update) continue;
      updates.push({ ...update, at: row.id });
      waiting.delete(key);
    }
  }
  // A continuation starts after the last message, without one of its own. A
  // turn that is only being admitted starts now.
  if (rows.at(-1)?.role !== 'user')
    report(receiver ? (receiver.startedAt?.getTime() ?? 0) : Number.POSITIVE_INFINITY);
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
  receiver?: Receiver,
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
  const updates = toolUpdates(rows, projected, receiver);
  const messages: ModelMessage[] = [];
  const place = (limit: number) => {
    while (updates.length && (order.get(updates[0].at ?? '') ?? rows.length) <= limit) {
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
