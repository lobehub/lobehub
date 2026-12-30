import { isRecord } from '@lobechat/utils/object';

import type { ProtocolEvent } from './heterogeneous-direct.stream';
import { nonNegativeNumber, parseProtocolStream } from './heterogeneous-direct.stream';

export type GatewayFinishReason = 'length' | 'stop' | 'tool_calls';

export interface GatewayToolCall {
  arguments: string;
  id: string;
  name: string;
}

export interface GatewayUsage {
  cachedInputTokens: number;
  /** Input tokens, cached and cache-written included. */
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  totalTokens: number;
}

/** What one model turn produced, assembled from the runtime's protocol stream. */
export interface GatewayResult {
  /** The `error` event's payload when the stream failed partway. */
  error?: unknown;
  finishReason: GatewayFinishReason;
  reasoning: string;
  reasoningSignature?: string;
  text: string;
  toolCalls: GatewayToolCall[];
  usage?: GatewayUsage;
  /** The runtime's own usage record, for vendors that split input tokens differently. */
  usageRecord?: Record<string, unknown>;
}

/** A text or reasoning delta carried by a protocol event, if the event is one. */
export const textDeltaOf = (
  event: ProtocolEvent,
): { content: string; reasoning: boolean } | undefined => {
  const reasoning = event.type === 'reasoning' || event.type === 'reasoning_part';
  if (event.type === 'text' || event.type === 'reasoning') {
    return typeof event.data === 'string' ? { content: event.data, reasoning } : undefined;
  }
  if (event.type === 'content_part' || event.type === 'reasoning_part') {
    const part = isRecord(event.data) ? event.data : undefined;
    return part?.partType === 'text' && typeof part.content === 'string'
      ? { content: part.content, reasoning }
      : undefined;
  }
  return undefined;
};

export interface ToolCallDelta {
  arguments?: string;
  id?: string;
  index: number;
  name?: string;
}

/** The tool-call deltas of a `tool_calls` event (OpenAI-style: id and name on the first one). */
export const toolCallDeltasOf = (event: ProtocolEvent): ToolCallDelta[] => {
  if (event.type !== 'tool_calls' || !Array.isArray(event.data)) return [];
  return event.data.flatMap((chunk) => {
    if (!isRecord(chunk) || typeof chunk.index !== 'number') return [];
    const fn = isRecord(chunk.function) ? chunk.function : {};
    return [
      {
        ...(typeof fn.arguments === 'string' && fn.arguments ? { arguments: fn.arguments } : {}),
        ...(typeof chunk.id === 'string' && chunk.id ? { id: chunk.id } : {}),
        index: chunk.index,
        ...(typeof fn.name === 'string' && fn.name ? { name: fn.name } : {}),
      },
    ];
  });
};

export const toGatewayUsage = (data: Record<string, unknown>): GatewayUsage => {
  const inputTokens = nonNegativeNumber(data.totalInputTokens) ?? 0;
  const outputTokens = nonNegativeNumber(data.totalOutputTokens) ?? 0;
  const reasoningTokens = nonNegativeNumber(data.outputReasoningTokens);
  return {
    cachedInputTokens: nonNegativeNumber(data.inputCachedTokens) ?? 0,
    inputTokens,
    outputTokens,
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
    totalTokens: nonNegativeNumber(data.totalTokens) ?? inputTokens + outputTokens,
  };
};

/**
 * Providers name their stop reasons differently (`length`, `max_tokens`,
 * Gemini's `MAX_TOKENS`); a turn that called tools always ends on them.
 */
export const toFinishReason = (raw: string | undefined, hasToolCalls: boolean) => {
  if (hasToolCalls) return 'tool_calls';
  return raw && /length|max_tokens|max_output/i.test(raw) ? 'length' : 'stop';
};

export const createResultAccumulator = () => {
  let error: unknown;
  let rawStop: string | undefined;
  let reasoning = '';
  let reasoningSignature: string | undefined;
  let text = '';
  let usageRecord: Record<string, unknown> | undefined;
  const tools = new Map<number, GatewayToolCall>();

  return {
    push(event: ProtocolEvent) {
      const delta = textDeltaOf(event);
      if (delta) {
        if (delta.reasoning) reasoning += delta.content;
        else text += delta.content;
        return;
      }
      for (const chunk of toolCallDeltasOf(event)) {
        const tool = tools.get(chunk.index) ?? { arguments: '', id: '', name: '' };
        tool.arguments += chunk.arguments ?? '';
        tool.id ||= chunk.id ?? '';
        tool.name ||= chunk.name ?? '';
        tools.set(chunk.index, tool);
      }
      if (event.type === 'reasoning_signature' && typeof event.data === 'string' && event.data) {
        reasoningSignature = event.data;
      } else if (event.type === 'usage' && isRecord(event.data)) {
        usageRecord = event.data;
      } else if (event.type === 'stop' && typeof event.data === 'string') {
        if (!rawStop && event.data !== 'message_stop') rawStop = event.data;
      } else if (event.type === 'error') {
        error ??= event.data;
      }
    },
    result(): GatewayResult {
      const toolCalls = [...tools.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, tool]) => ({ ...tool, id: tool.id || `call_${index}` }));
      return {
        ...(error === undefined ? {} : { error }),
        finishReason: toFinishReason(rawStop, toolCalls.length > 0),
        reasoning,
        ...(reasoningSignature ? { reasoningSignature } : {}),
        text,
        toolCalls,
        ...(usageRecord ? { usage: toGatewayUsage(usageRecord), usageRecord } : {}),
      };
    },
  };
};

/** Read a runtime protocol stream to its end and assemble the turn. */
export const collectGatewayResult = async (
  source: ReadableStream<Uint8Array>,
): Promise<GatewayResult> => {
  const accumulator = createResultAccumulator();
  const reader = parseProtocolStream(source).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    accumulator.push(value);
  }
  return accumulator.result();
};
