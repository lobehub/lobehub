import { equals } from '@bufbuild/protobuf';
import type { ChatMethodOptions, ChatStreamPayload } from '@lobechat/model-runtime';
import type { ToolActivationPlan } from '@lobechat/types';
import { stableJsonDigest } from '@lobechat/utils';
import pMap from 'p-map';

import {
  type ModelMessage,
  ModelMessageSchema,
  type StreamModelRequest,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import type { ToolCall } from '@/server/modules/AgentLoop/proto/plan_pb';

import { canonical } from './sources';
import { sha256 } from './state';
import type { TurnStore } from './turnStore';

export const toolAnchorFeature = 'tool_anchors.v1';
export type AnchorMode = 'additional_tools' | 'tool_search' | 'tool_addition';
type Owner = Awaited<ReturnType<TurnStore['dispatch']>>;
type Anchor = { index: number; names: string[] };
type Options = Pick<ChatMethodOptions, 'getToolActivationContext' | 'toolActivationPlan'>;

/** Placement hints only. Credentials, message bodies and previous schemas never
 * come from this cache. The host supplies the eligible definitions on every call. */
export type ToolBaseline = {
  anchors: Anchor[];
  attempt: string;
  calls: string[];
  revision: string;
  definitions: Record<string, string>;
  iterationNo: number;
  scope: string;
};
export type PriorTools = { messages: ModelMessage[]; tools?: ToolBaseline };

export function toolAnchorMode(provider: string): AnchorMode | undefined {
  if (provider === 'anthropic')
    return process.env.ANTHROPIC_ENABLE_INLINE_TOOLS === '1' ? 'tool_addition' : undefined;
  const setting =
    provider === 'openai'
      ? process.env.OPENAI_RESPONSES_TOOL_ANCHORING
      : provider === 'azure'
        ? process.env.AZURE_OPENAI_RESPONSES_TOOL_ANCHORING
        : undefined;
  // The SDK also checks the actual model, endpoint and transport. Loop
  // requires an explicit selection even when the SDK has an official default.
  if (setting === 'additional_tools' || setting === 'tool_search') return setting;
}

const disabled = new Map<string, number>();
const callHash = (call: ToolCall) =>
  sha256(JSON.stringify([call.id, call.name, call.argumentsJson]));

function pairedTail(input: StreamModelRequest, prior: PriorTools, baseline: ToolBaseline) {
  const index = prior.messages.length;
  const lead = input.messages[index];
  if (
    !baseline.calls.length ||
    lead?.role !== 'assistant' ||
    lead.id !== baseline.attempt ||
    lead.toolCalls.length !== baseline.calls.length ||
    input.messages.length !== index + baseline.calls.length + 1
  )
    return false;

  const ids = new Set<string>();
  for (const [i, call] of lead.toolCalls.entries()) {
    const result = input.messages[index + i + 1];
    if (
      !call.id ||
      ids.has(call.id) ||
      baseline.calls[i] !== callHash(call) ||
      result.role !== 'tool' ||
      result.toolCallId !== call.id ||
      result.parentId !== lead.id ||
      !result.id ||
      result.version ||
      result.parts.length ||
      result.toolCalls.length ||
      !result.content ||
      /"(?:executed"\s*:\s*false|state"\s*:\s*"running"|status"\s*:\s*"(?:unknown|interrupted|pending_approval)")/.test(
        result.content,
      )
    )
      return false;
    ids.add(call.id);
  }
  return !prior.messages.some(
    (m) => ids.has(m.toolCallId) || m.toolCalls.some((c) => ids.has(c.id)),
  );
}

/** One accepted, complete tool exchange can introduce new definitions.
 * Replacement, removal, reauthorization without additions, or a changed
 * history always uses the current full catalog as a new baseline. */
export class ToolChanges {
  #baseline: ToolBaseline;
  #key: string;
  #reason = 'cold';
  #anchors: Anchor[] = [];
  readonly mode: AnchorMode;
  readonly options: Options = {};
  constructor(mode: AnchorMode, key: string, baseline: ToolBaseline) {
    this.mode = mode;
    this.#key = key;
    this.#baseline = baseline;
  }

  get expected() {
    return this.#anchors.length ? this.mode : undefined;
  }

  report(actual?: AnchorMode) {
    return {
      mode: actual ?? 'full',
      reason: actual ? 'anchored' : this.expected ? 'sdk_fallback' : this.#reason,
      additions: actual ? this.#anchors.length : 0,
    };
  }

  disable() {
    if (disabled.size >= 256) {
      const first = disabled.keys().next().value;
      if (first) disabled.delete(first);
    }
    disabled.set(this.#key, Date.now() + 600_000);
  }

  accepted(calls: ToolCall[], actual?: AnchorMode): ToolBaseline {
    return { ...this.#baseline, anchors: actual ? this.#anchors : [], calls: calls.map(callHash) };
  }

  static async prepare(
    input: StreamModelRequest,
    owner: Owner,
    payload: ChatStreamPayload,
    prior?: PriorTools,
  ) {
    const plan = owner.plan;
    const route = plan?.route;
    const mode = toolAnchorMode(input.provider);
    if (
      !mode ||
      !plan?.features.includes(toolAnchorFeature) ||
      !route?.routeRef ||
      !route.authorizationRef ||
      !plan.versions ||
      !payload.tools?.length ||
      plan.tools.length !== payload.tools.length ||
      plan.tools.some((tool, i) => tool.name !== payload.tools?.[i].function.name) ||
      input.messages.some((m) => m.parts.some((p) => p.attachmentRef))
    )
      return;
    const revision = sha256(canonical(plan.tools.map((t) => [t.name, t.version])));
    const key = sha256(
      canonical([route.routeRef, route.authorizationRef, input.provider, input.model, mode]),
    );
    const scope = sha256(
      canonical([
        key,
        owner.userId,
        owner.workspaceId,
        owner.agentId,
        owner.topicId,
        plan.generation,
        plan.threadId,
        plan.groupId,
        plan.versions.instructions,
        input.systemRole,
        route.protocol,
        route.capabilities,
        input.plan?.route?.optionsJson,
      ]),
    );
    // Grants rotate when any installation changes. Compare definitions without
    // the opaque grant, then fetch the schema from today's validated catalog.
    const definitions = Object.fromEntries(
      plan.tools.map(({ version: _grant, ...tool }) => [tool.name, sha256(canonical(tool))]),
    );
    const next = new ToolChanges(mode, key, {
      anchors: [],
      attempt: input.attemptId,
      calls: [],
      revision,
      definitions,
      iterationNo: input.iterationNo,
      scope,
    });
    if (
      !input.plan?.features.includes(toolAnchorFeature) ||
      (disabled.get(key) ?? 0) > Date.now()
    ) {
      next.#reason = 'disabled';
      return next;
    }
    const baseline = prior?.tools;
    if (!prior || !baseline) return next;
    if (baseline.scope !== scope || baseline.iterationNo + 1 !== input.iterationNo) {
      next.#reason = 'scope_changed';
      return next;
    }
    const before = Object.keys(baseline.definitions);
    const added = plan.tools
      .map((t) => t.name)
      .filter((name) => !Object.hasOwn(baseline.definitions, name));
    if (
      before.some((name) => definitions[name] !== baseline.definitions[name]) ||
      (!added.length && revision !== baseline.revision)
    ) {
      next.#reason = 'catalog_changed';
      return next;
    }
    if (!added.length && !baseline.anchors.length) {
      next.#reason = 'unchanged';
      return next;
    }
    if (
      prior.messages.length >= input.messages.length ||
      prior.messages.some(
        (m, i) => m !== input.messages[i] && !equals(ModelMessageSchema, m, input.messages[i]),
      ) ||
      !pairedTail(input, prior, baseline)
    ) {
      next.#reason = 'exchange_changed';
      return next;
    }
    const anchors = [...baseline.anchors];
    if (added.length) anchors.push({ index: input.messages.length - 1, names: added });
    const byName = new Map(payload.tools.map((tool) => [tool.function.name, tool]));
    const anchored = new Set(anchors.flatMap((a) => a.names));
    // Bound both the number of historical edits and the estimated markup
    // relative to the reusable declarations. No provider cache hit is assumed.
    const baseBytes = Buffer.byteLength(
      JSON.stringify(payload.tools.filter((t) => !anchored.has(t.function.name))),
    );
    if (
      anchors.length > 16 ||
      baseBytes <= Buffer.byteLength(JSON.stringify(anchors)) + anchors.length * 192
    ) {
      next.#reason = 'folded';
      return next;
    }
    const results: ToolActivationPlan['results'] = [];
    for (const { index, names } of anchors) {
      const item = input.messages[index];
      const content = payload.messages[index + Number(!!input.systemRole)]?.content;
      if (
        item?.role !== 'tool' ||
        typeof content !== 'string' ||
        item.content !== content ||
        names.some((name) => !byName.has(name))
      ) {
        next.#reason = 'exchange_changed';
        return next;
      }
      const revisions = await pMap(
        names,
        async (name) => [name, await stableJsonDigest(byName.get(name))] as const,
        { concurrency: 8 },
      );
      results.push({
        callId: item.toolCallId,
        content,
        definitionRevisions: Object.fromEntries(revisions),
        toolNames: names,
      });
    }
    next.#anchors = anchors;
    if (mode === 'tool_addition') {
      next.options.getToolActivationContext = async () => ({
        additions: results.map(({ callId, toolNames, definitionRevisions }) => ({
          afterToolCallId: callId,
          definitionRevisions,
          instructions: '',
          names: toolNames,
        })),
      });
    } else next.options.toolActivationPlan = { results };
    return next;
  }
}
