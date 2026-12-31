import type OpenAI from 'openai';

import type { ChatCompletionTool, ChatStreamPayload } from '../../../types';

/**
 * Convert a Chat Completions function tool into a Responses function tool.
 *
 * Every place a Responses request declares a function tool goes through here: the
 * top-level `tools` list, a historical `additional_tools` / `tool_search_output` item
 * (`buildAnchoredToolItems`), and the ChatGPT Responses Lite leading item. A tool is
 * therefore serialized identically wherever it is declared, and moving between the
 * top-level list and an anchor never changes its definition.
 *
 * Chat Completions runs a tool without `strict` non-strict, the Responses API does not: it
 * rewrites the schema into strict mode, so optional properties become required and the model
 * has to invent a value for each, and it refuses the request when an `additional_tools` item
 * uses a keyword strict mode lacks. A tool that does not ask for `strict` is therefore
 * declared `strict: false`; a `strict` the caller set is kept.
 */
export const convertChatCompletionToolToResponseTool = (
  tool: ChatCompletionTool,
): OpenAI.Responses.Tool => {
  // Native tools such as `{ type: 'web_search' }` come through here too, without `function`.
  const fn = tool.function as
    (ChatCompletionTool['function'] & { strict?: boolean | null }) | undefined;

  return {
    type: tool.type,
    ...fn,
    ...(fn && { strict: fn.strict ?? false }),
  } as OpenAI.Responses.Tool;
};

/** Remove Chat Completions-only fields before sending a Responses request. */
export const stripChatCompletionParameters = (payload: Partial<ChatStreamPayload>) => {
  const {
    apiMode: _apiMode,
    frequency_penalty: _frequency,
    presence_penalty: _presence,
    dropMismatchedThinking: _dropMismatched,
    preserveThinking: _thinking,
    ...rest
  } = payload;
  return rest;
};
