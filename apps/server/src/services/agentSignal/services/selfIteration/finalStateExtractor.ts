import type { AgentState } from '@lobechat/agent-runtime';

import { normalizeCompletionMessages } from '@/server/services/agentRuntime/CompletionLifecycle/messageContent';

/**
 * Tool result kind discriminator.
 *
 * - `read`     : read-only evidence tools (getEvidenceDigest, getManagedSkill, …)
 * - `artifact` : side-effect-free output tools (recordReflectionIdea, recordSelfReviewIdea,
 *                recordSelfFeedbackIntent)
 * - `mutation` : durable resource write tools (writeMemory, createSkillIfAbsent,
 *                replaceSkillContentCAS, createSelfReviewProposal, …)
 *
 * Attach this field to every tool result returned by self-iteration tools so
 * that extractFromFinalState can efficiently partition outcomes without
 * inspecting tool names.
 */
export type ToolResultKind = 'artifact' | 'mutation' | 'read';

export interface ToolResultWithKind {
  /** Tool API name (e.g. 'writeMemory'). */
  apiName?: string;
  /** Parsed tool result data. */
  data: unknown;
  /** Discrimination tag set by the tool implementation. */
  kind: ToolResultKind;
  /** Tool call id this result belongs to. */
  toolCallId?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseContent = (content: unknown): unknown => {
  if (typeof content !== 'string') return content;
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
};

/**
 * Extracts tool results of a specific kind from AgentState finalState.
 *
 * Use when:
 * - Completion policy writers need to reconstruct structured output after an
 *   execAgent run completes (replacing the old side-channel closure accumulators).
 * - Replay / eval tooling needs to inspect idea / intent / write outcomes from
 *   a persisted snapshot without re-running the agent.
 *
 * Expects:
 * - Tool messages in state.messages carry a `pluginState.kind` or a top-level
 *   `kind` field set by the self-iteration tool implementation.
 * - Messages without a `kind` field are silently skipped.
 * - Tool results may be folded into an `assistantGroup`, the shape every step reloads
 *   `state.messages` into; they are expanded back before reading.
 *
 * Returns:
 * - Array of ToolResultWithKind matching the requested kind, in message order.
 */
export const extractFromFinalState = (
  finalState: AgentState,
  kind: ToolResultKind,
): ToolResultWithKind[] => {
  const results: ToolResultWithKind[] = [];

  for (const message of normalizeCompletionMessages(finalState.messages ?? [])) {
    if (message.role !== 'tool') continue;

    const content = parseContent(message.content);
    const contentRecord = isRecord(content) ? content : undefined;

    const pluginState = isRecord(message.pluginState) ? message.pluginState : undefined;
    const resultKind = contentRecord?.kind ?? pluginState?.kind;

    if (resultKind !== kind) continue;

    // `apiName` rides in the result content (stamped alongside `kind` by the tool
    // runtime), because the agent runtime persists tool messages without a
    // message-level `apiName`. Fall back to `message.apiName` for any producer
    // that does set it.
    const apiName =
      typeof contentRecord?.apiName === 'string'
        ? contentRecord.apiName
        : typeof message.apiName === 'string'
          ? message.apiName
          : undefined;

    results.push({
      apiName,
      data: contentRecord ?? content,
      kind,
      toolCallId: typeof message.tool_call_id === 'string' ? message.tool_call_id : undefined,
    });
  }

  return results;
};

/**
 * Convenience: extract all mutation outcomes from finalState.
 */
export const extractMutations = (finalState: AgentState) =>
  extractFromFinalState(finalState, 'mutation');

/**
 * Convenience: extract all artifact outcomes (ideas, intents) from finalState.
 */
export const extractArtifacts = (finalState: AgentState) =>
  extractFromFinalState(finalState, 'artifact');
