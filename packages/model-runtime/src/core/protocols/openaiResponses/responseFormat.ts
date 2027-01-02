import type { ChatResponseFormat, ChatStreamPayload } from '../../../types';

/**
 * Responses APIs take structured output constraints under `text.format`, while
 * callers still send the Chat Completions `response_format`.
 */
export const mapResponseFormatToResponsesText = (
  responseFormat?: ChatResponseFormat,
  text?: ChatStreamPayload['text'],
) => {
  if (!responseFormat) return text;

  if (responseFormat.type === 'json_schema') {
    return {
      ...text,
      format: { type: 'json_schema', ...responseFormat.json_schema },
    };
  }

  return {
    ...text,
    format: { type: responseFormat.type },
  };
};
