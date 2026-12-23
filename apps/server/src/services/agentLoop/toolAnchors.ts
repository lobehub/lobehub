import { ActivatorApiName, LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import {
  type LobeToolManifest,
  renderPlaceholderTemplate,
  renderToolInstructions,
} from '@lobechat/context-engine';
import type { ChatStreamPayload } from '@lobechat/model-runtime';
import { isRecord } from '@lobechat/utils/object';
import { z } from 'zod';

import type { ModelMessage, StreamModelRequest } from '@/server/modules/AgentLoop/proto/loop_pb';
import type { Plan, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import { frozenContext } from './frozenContext';
import { canonical } from './sources';
import type { Row } from './spineRows';
import { sha256 } from './state';
import type { Activation } from './toolActivation';
import type { ToolVariables } from './toolVariables';

export type ToolAnchor = {
  callId: string;
  contentHash: string;
  instructions: string;
  names: string[];
  routeRef: string;
};

const stamp = z.object({
  identifier: z.string(),
  definitionRevision: z.string(),
});
const declarations = (tools: ToolDefinition[]) =>
  sha256(canonical(tools.map(({ version: _grant, ...tool }) => tool)));

async function describe(
  discovery: ToolDiscoveryResult,
  tools: ToolDefinition[],
  variables: ToolVariables,
) {
  const manifests: LobeToolManifest[] = [];
  for (const id of new Set(tools.map((t) => t.namespace))) {
    const manifest: LobeToolManifest | undefined = discovery.toolManifestMap[id];
    if (!manifest || manifest.identifier !== id || !manifest.systemRole) continue;
    if (
      !manifest.api.every((api) => tools.some((t) => t.namespace === id && t.apiName === api.name))
    )
      continue;
    manifests.push(manifest);
  }
  if (!manifests.length) return '';
  const text = renderToolInstructions(manifests);
  return text.includes('{{') ? renderPlaceholderTemplate(text, await variables(text)) : text;
}

/** Record only a hash next to the activator's public status. The original
 * result body stays ordinary tool output. A replay always re-authorizes and
 * re-renders the definitions from the current installation. */
export async function activatedContext(
  plan: Plan,
  tools: ToolDefinition[],
  discovery: ToolDiscoveryResult,
  activation: Activation,
  variables: ToolVariables,
) {
  const context = frozenContext(plan);
  const { result, callId } = activation;
  if (
    !context ||
    !callId ||
    !activation.changed ||
    !result?.success ||
    !isRecord(result.state) ||
    !Array.isArray(result.state.activatedTools) ||
    !plan.route
  )
    return plan.contextJson;
  const { routeRef } = plan.route;
  const existing = new Set(plan.tools.map((tool) => tool.name));
  const added = tools.filter((tool) => !existing.has(tool.name));
  if (!added.length) return plan.contextJson;
  for (const item of result.state.activatedTools) {
    if (!isRecord(item)) continue;
    const group = added.filter((tool) => tool.namespace === item.identifier);
    if (group.length) item.definitionRevision = declarations(group);
  }
  const anchor: ToolAnchor = {
    callId,
    routeRef,
    contentHash: sha256(result.content ?? ''),
    names: added.map((tool) => tool.name),
    instructions: await describe(discovery, added, variables),
  };
  return JSON.stringify({ ...context, anchors: [...(context.anchors ?? []), anchor] });
}

export async function historicalAnchors(
  rows: Row[],
  history: ModelMessage[],
  tools: ToolDefinition[],
  discovery: ToolDiscoveryResult,
  { model, provider }: { model: string; provider: string },
  variables: ToolVariables,
) {
  const anchors: ToolAnchor[] = [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const seen = new Set<string>();
  let assistant: ModelMessage | undefined;
  for (const msg of history) {
    if (msg.role !== 'tool') {
      assistant = msg.role === 'assistant' ? msg : undefined;
      continue;
    }
    const row = byId.get(msg.id);
    if (
      !row ||
      row.identifier !== LobeActivatorIdentifier ||
      row.apiName !== ActivatorApiName.activateTools ||
      !assistant?.routeRef ||
      assistant.provider !== provider ||
      byId.get(assistant.id)?.model !== model ||
      !assistant.toolCalls.some((c) => c.id === msg.toolCallId) ||
      !Array.isArray(row.activatedTools)
    )
      continue;
    const selected: ToolDefinition[] = [];
    for (const item of row.activatedTools) {
      const parsed = stamp.safeParse(item);
      if (!parsed.success || seen.has(parsed.data.identifier)) continue;
      const group = tools.filter((t) => t.namespace === parsed.data.identifier);
      if (!group.length || declarations(group) !== parsed.data.definitionRevision) continue;
      seen.add(parsed.data.identifier);
      selected.push(...group);
    }
    if (selected.length)
      anchors.push({
        callId: msg.toolCallId,
        contentHash: sha256(msg.content),
        routeRef: assistant.routeRef,
        names: selected.map((t) => t.name),
        instructions: await describe(discovery, selected, variables),
      });
  }
  return anchors;
}

/** Keep only exact, complete pairs from this route. If compression or a route
 * switch loses the exchange, the active tool returns to the top-level set. */
export function applyToolAnchors(
  plan: Plan,
  input: StreamModelRequest,
  payload: ChatStreamPayload,
) {
  const context = frozenContext(plan);
  if (!context) return;
  // A rebuilt plan with no matching activation has explicitly folded all
  // declarations into its baseline. Never infer a declaration from an
  // unrelated successful call in the previous iteration.
  const configured = context.anchors;
  if (!configured?.length) return [];
  const available = new Set(payload.tools?.map((t) => t.function.name));
  const resolved: { index: number; names: string[] }[] = [];
  const baseline: string[] = [];
  const claimed = new Set<string>();
  for (const item of configured) {
    if (!item.names.every((name) => available.has(name) && !claimed.has(name))) continue;
    for (const name of item.names) claimed.add(name);
    const matches = input.messages.flatMap((message, index) =>
      message.role === 'tool' && message.toolCallId === item.callId ? [index] : [],
    );
    const index = matches[0];
    const source = input.messages[index];
    const target = payload.messages[index + Number(!!input.systemRole)];
    let start = index - 1;
    while (input.messages[start]?.role === 'tool') start--;
    const caller = input.messages[start];
    if (
      matches.length !== 1 ||
      !source ||
      source.version ||
      source.parts.length ||
      caller?.role !== 'assistant' ||
      !caller.toolCalls.some((c) => c.id === item.callId) ||
      item.routeRef !== plan.route?.routeRef ||
      input.provider !== plan.route?.provider ||
      input.model !== plan.route.model ||
      sha256(source.content) !== item.contentHash ||
      !target ||
      typeof target.content !== 'string'
    ) {
      if (item.instructions) baseline.push(item.instructions);
      continue;
    }
    if (item.instructions) {
      const text = target.content.replace(
        'Usage instructions for the activated items are in the system prompt.',
        'Usage instructions for the activated tools follow.',
      );
      target.content = [text, item.instructions].filter(Boolean).join('\n\n');
    }
    resolved.push({ index, names: item.names });
  }
  if (baseline.length) {
    const first = payload.messages[0];
    if (first?.role === 'system' && typeof first.content === 'string')
      first.content += ['', ...baseline].join('\n\n');
    else payload.messages.unshift({ role: 'system', content: baseline.join('\n\n') });
    return [];
  }
  return resolved;
}
