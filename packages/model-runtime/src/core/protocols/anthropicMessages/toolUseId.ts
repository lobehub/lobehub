import type { OpenAIChatMessage } from '../../../types';

/**
 * The ID the Messages API accepts for a call another provider numbered. It
 * documents `^[a-zA-Z0-9_-]+$` for `tool_use.id` and `tool_use_id` and refuses
 * the whole request otherwise, so a topic that ran on Kimi
 * (`functions.search:0`) could not continue on Claude.
 *
 * Every refused character is spelled out by its code point, so IDs that differ
 * only in those characters stay apart. The result depends on the ID alone: a
 * call keeps its ID in every later request, which the prompt cache needs.
 */
export const toAnthropicToolUseId = (id: string) =>
  id.replaceAll(/[^\w-]/gu, (char) => `_x${char.codePointAt(0)!.toString(16)}_`);

/**
 * Kimi writes `functions.<tool>:<n>` itself, so on a Messages-compatible
 * endpoint it gets its IDs back unchanged. `k2p5` is Kimi Coding Plan's alias.
 */
const isKimiModel = (model: string) => /kimi|moonshot|^k\d+p\d+$/i.test(model);

/**
 * The messages with tool call IDs the model accepts, on the calls and on the
 * results that answer them. `requestModel` is the model the endpoint is asked
 * for, after a channel's model mapping.
 */
export const withAcceptedToolUseIds = (
  messages: OpenAIChatMessage[],
  requestModel: string,
): OpenAIChatMessage[] =>
  isKimiModel(requestModel)
    ? messages
    : messages.map((message) => ({
        ...message,
        ...(message.tool_calls && {
          tool_calls: message.tool_calls.map((call) =>
            call.id ? { ...call, id: toAnthropicToolUseId(call.id) } : call,
          ),
        }),
        ...(message.tool_call_id && { tool_call_id: toAnthropicToolUseId(message.tool_call_id) }),
      }));
