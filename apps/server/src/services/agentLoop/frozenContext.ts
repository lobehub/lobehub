import { create } from '@bufbuild/protobuf';
import type { ChatStreamPayload } from '@lobechat/model-runtime';

import { type ModelMessage, ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { type Material, MaterialSchema, type Plan } from '@/server/modules/AgentLoop/proto/plan_pb';
import type { ServerCallLlmContextBuildResult } from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextBuilder';

import type { operationMediaCapabilities } from '../aiAgent/pipeline/operationInitSlots';
import { version } from './sources';
import { sha256 } from './state';
import type { ToolAnchor } from './toolAnchors';

type Role = 'user' | 'assistant' | 'system' | 'tool';
type FrozenSource = {
  id: string;
  model?: string;
  provider?: string;
  name?: string;
  content?: string;
  digest?: string;
  role?: Role;
};
type Insert = { role: Role; content: string; before?: string; id: string };
export type FrozenContext = {
  sources: FrozenSource[];
  anchors?: ToolAnchor[];
  insertions: Insert[];
  instructions?: string;
  modelParameters: Partial<ChatStreamPayload>;
  mediaCapabilities?: ReturnType<typeof operationMediaCapabilities>;
  workingDirectory?: string;
};

export function frozenContext(plan?: Pick<Plan, 'contextJson'>): FrozenContext | undefined {
  return plan?.contextJson ? JSON.parse(plan.contextJson) : undefined;
}

export function operationModelConfig(plan: Plan, model: string, provider: string) {
  const mediaCapabilities = frozenContext(plan)?.mediaCapabilities;
  return { model, provider, ...(mediaCapabilities && { mediaCapabilities }) };
}

export function instructionVersion(materials: Material[], contextJson?: string) {
  return version(contextJson ? [materials, contextJson] : materials);
}

/** Retain the engine's generated messages, and only changed text for real rows.
 * History authorization, file resolution, tool pairing and media stay live.
 * No raw state, provider signatures, signed media or executor bindings go into the plan. */
export function freezePrompt(
  result: ServerCallLlmContextBuildResult,
  history: ModelMessage[],
  options: Pick<
    FrozenContext,
    'instructions' | 'modelParameters' | 'workingDirectory' | 'anchors' | 'mediaCapabilities'
  >,
) {
  const byId = new Map(history.map((m) => [m.id, m]));
  const materials: Material[] = [];
  const sources: FrozenSource[] = [];
  const insertions: Insert[] = [];
  const pending: Insert[] = [];
  for (const [index, message] of result.processedMessages.entries()) {
    const id = result.sourceMessageIds?.[index];
    const original = id && byId.get(id);
    const role = message.role as Role;
    const content =
      typeof message.content === 'string'
        ? message.content
        : (message.content
            ?.flatMap((part) => (part.type === 'text' ? [part.text] : []))
            .join('\n') ?? '');
    if (original) {
      const source: FrozenSource = { id: original.id };
      if (role !== original.role) source.role = role;
      if (role === 'assistant') {
        if (message.model) source.model = message.model;
        if (message.provider) source.provider = message.provider;
      }
      if (role === 'tool' && message.name) source.name = message.name;
      // The authority for tool results is always the message, even for a
      // subsequent collaborator, an edited card, or a delayed approval.
      if (original.role !== 'tool' && original.content !== content) {
        source.content = content;
        source.digest = sha256(original.content);
      }
      for (const item of pending) item.before = source.id;
      pending.length = 0;
      sources.push(source);
    } else if (role === 'system') {
      const value = {
        id: 'system',
        kind: 'system',
        text: content,
        origin: 'messages-engine',
        required: true,
      };
      materials.push(create(MaterialSchema, { ...value, version: version(value) }));
    } else if (role === 'user' || role === 'assistant') {
      const insertion: Insert = {
        role,
        content,
        id: 'context:' + index + ':' + sha256(content).slice(0, 12),
      };
      pending.push(insertion);
      insertions.push(insertion);
    }
  }
  const frozen: FrozenContext = { ...options, sources, insertions };
  return { materials, contextJson: JSON.stringify(frozen) };
}

export function applyFrozenPrompt(history: ModelMessage[], frozen?: FrozenContext) {
  if (!frozen) return history;
  const sources = new Map(frozen.sources.map((source) => [source.id, source]));
  const insertions = new Map<string | undefined, ModelMessage[]>();
  for (const { before, ...item } of frozen.insertions) {
    const items = insertions.get(before) ?? [];
    items.push(create(ModelMessageSchema, item));
    insertions.set(before, items);
  }
  const result: ModelMessage[] = [];
  let remaining = history.reduce((count, message) => count + Number(sources.has(message.id)), 0);
  for (const message of history) {
    const source = sources.get(message.id);
    if (source) {
      result.push(...(insertions.get(message.id) ?? []));
      if (source.content !== undefined && source.digest === sha256(message.content))
        message.content = source.content;
      if (source.role) message.role = source.role;
      if (source.name) message.name = source.name;
      message.parts = message.parts.filter((part) => part.origin !== 'sent-at');
    }
    result.push(message);
    if (source && --remaining === 0) result.push(...(insertions.get(undefined) ?? []));
  }
  return result;
}
