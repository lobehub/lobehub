import type { OpenAIChatMessage } from '../../../types';

/**
 * The ID the Messages API accepts for a call another provider numbered. It
 * documents `^[a-zA-Z0-9_-]+$` for `tool_use.id` and `tool_use_id` and refuses
 * the whole request otherwise, so a topic that ran on Kimi
 * (`functions.search:0`) could not continue on Claude.
 *
 * Every refused character is spelled out by its code point. The result depends
 * on the ID alone: IDs that differ stay different, and a call keeps its ID in
 * every later request, which the prompt cache needs.
 */
export const toAnthropicToolUseId = (id: string) =>
  id.replaceAll(/[^\w-]/gu, (char) => `_x${char.codePointAt(0)!.toString(16)}_`);

/** Apply {@link toAnthropicToolUseId} to the calls and the results that answer them. */
export const withAnthropicToolUseIds = (messages: OpenAIChatMessage[]): OpenAIChatMessage[] =>
  messages.map((message) => ({
    ...message,
    ...(message.tool_calls && {
      tool_calls: message.tool_calls.map((call) =>
        call.id ? { ...call, id: toAnthropicToolUseId(call.id) } : call,
      ),
    }),
    ...(message.tool_call_id && { tool_call_id: toAnthropicToolUseId(message.tool_call_id) }),
  }));
