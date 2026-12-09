import type { UIChatMessage } from '@lobechat/types';

import { sliceHead } from '../../textWindow';

/**
 * Per-result cap for tool output in the summarization input.
 *
 * Tool results make up most of the compression input, and the summarizer only
 * needs their gist, so they are cut to the head, as Pi / OpenClaw (2000 chars)
 * and opencode do.
 */
export const COMPRESSION_TOOL_RESULT_MAX_CHARS = 2000;

/**
 * Per-call cap for tool arguments. Most arguments are short; the long tail is
 * file contents being written, which the result and later turns already describe.
 */
export const COMPRESSION_TOOL_ARGUMENTS_MAX_CHARS = 1000;

export const truncateForSummary = (text: string, maxChars: number) => {
  if (text.length <= maxChars) return text;

  const head = sliceHead(text, maxChars);
  return `${head}\n[... ${text.length - head.length} more characters truncated]`;
};

const toolName = (tool: { apiName?: string; identifier?: string }) =>
  [tool.identifier, tool.apiName].filter(Boolean).join('.') || 'unknown';

const formatError = (error: any): string | undefined => {
  if (!error) return;
  if (typeof error === 'string') return error;

  return error.message ?? error.body?.message ?? JSON.stringify(error);
};

const serializeAssistant = (message: UIChatMessage) => {
  const parts: string[] = [];
  if (message.content) parts.push(`<assistant>${message.content}</assistant>`);

  for (const tool of message.tools ?? []) {
    parts.push(
      `<tool_call name="${toolName(tool)}">${truncateForSummary(
        tool.arguments ?? '',
        COMPRESSION_TOOL_ARGUMENTS_MAX_CHARS,
      )}</tool_call>`,
    );
  }

  return parts.join('\n');
};

const serializeToolResult = (message: UIChatMessage) => {
  const error = formatError(message.pluginError);
  const content = message.content || error || '';
  const name = message.plugin ? toolName(message.plugin) : 'unknown';
  const status = error ? ' status="error"' : '';

  return `<tool_result name="${name}"${status}>${truncateForSummary(
    content,
    COMPRESSION_TOOL_RESULT_MAX_CHARS,
  )}</tool_result>`;
};

/**
 * Serialize messages for the compression summarizer.
 *
 * Unlike `chatHistoryPrompts`, this keeps which tools the assistant called and
 * with which arguments (previously dropped, so the summary only saw results), and
 * truncates tool output and arguments to keep the request small. Reasoning is
 * omitted on purpose: it is large, and visible text plus tool calls already
 * record what happened.
 */
export const compressionHistoryPrompts = (messages: UIChatMessage[]) => {
  const lines = messages
    .map((message) => {
      switch (message.role) {
        case 'assistant': {
          return serializeAssistant(message);
        }
        case 'tool': {
          return serializeToolResult(message);
        }
        default: {
          return `<${message.role}>${message.content}</${message.role}>`;
        }
      }
    })
    .filter(Boolean);

  return `<chat_history>
${lines.join('\n')}
</chat_history>`;
};
