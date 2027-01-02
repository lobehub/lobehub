import type { ChatToolChoice } from '@lobechat/model-runtime';
import { isRecord } from '@lobechat/utils/object';

import { toAnthropicStreamUsage } from './heterogeneous-direct.stream';
import type { GatewayResult } from './model-gateway.result';

/** Anthropic `tool_choice` (`auto` / `any` / `tool` / `none`) as the runtime's OpenAI-style choice. */
export const anthropicToolChoiceOf = (value: unknown): ChatToolChoice | undefined => {
  if (!isRecord(value)) return undefined;
  switch (value.type) {
    case 'auto': {
      return 'auto';
    }
    case 'any': {
      return 'required';
    }
    case 'none': {
      return 'none';
    }
    case 'tool': {
      return typeof value.name === 'string'
        ? { function: { name: value.name }, type: 'function' }
        : undefined;
    }
    default: {
      return undefined;
    }
  }
};

const parseToolInput = (args: string): unknown => {
  if (!args.trim()) return {};
  try {
    return JSON.parse(args);
  } catch {
    return {};
  }
};

const stopReasonOf = (result: GatewayResult) => {
  switch (result.finishReason) {
    case 'tool_calls': {
      return 'tool_use';
    }
    case 'length': {
      return 'max_tokens';
    }
    default: {
      return 'end_turn';
    }
  }
};

/** The non-streaming Messages API response of one assembled turn. */
export const buildAnthropicMessage = (
  result: GatewayResult,
  meta: { id: string; model: string },
) => ({
  content: [
    ...(result.reasoning || result.reasoningSignature
      ? [
          {
            signature: result.reasoningSignature ?? '',
            thinking: result.reasoning,
            type: 'thinking' as const,
          },
        ]
      : []),
    ...(result.text ? [{ text: result.text, type: 'text' as const }] : []),
    ...result.toolCalls.map((tool) => ({
      id: tool.id,
      input: parseToolInput(tool.arguments),
      name: tool.name,
      type: 'tool_use' as const,
    })),
  ],
  id: meta.id,
  model: meta.model,
  role: 'assistant' as const,
  stop_reason: stopReasonOf(result),
  stop_sequence: null,
  type: 'message' as const,
  usage: toAnthropicStreamUsage(result.usageRecord ?? {}),
});
