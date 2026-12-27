import type { UIChatMessage } from '@lobechat/types';

import { sliceHead } from '../../textWindow';

/**
 * Per-result cap for older tool output in the summarization input.
 *
 * Tool results make up most of the compression input. Older results have
 * usually been digested by the assistant turns that followed them, so they are
 * cut to the head, as Pi / OpenClaw (2000 chars) do.
 */
export const COMPRESSION_TOOL_RESULT_MAX_CHARS = 2000;

/**
 * Newest tool output, counted backwards from the end of the history, that stays
 * verbatim (the result crossing the budget is kept whole too).
 *
 * The latest results are often not yet restated by any assistant turn, and their
 * findings can sit anywhere in a long output (a PR list, a query result), so a
 * head cut loses facts the summary needs. opencode protects recent tool output
 * the same way when pruning.
 */
export const COMPRESSION_RECENT_TOOL_RESULT_CHARS = 80_000;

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

const toolResultContent = (message: UIChatMessage) =>
  message.content || formatError(message.pluginError) || '';

const serializeToolResult = (message: UIChatMessage, keepWhole: boolean) => {
  const content = toolResultContent(message);
  const name = message.plugin ? toolName(message.plugin) : 'unknown';
  const status = message.pluginError ? ' status="error"' : '';

  return `<tool_result name="${name}"${status}>${
    keepWhole ? content : truncateForSummary(content, COMPRESSION_TOOL_RESULT_MAX_CHARS)
  }</tool_result>`;
};

/**
 * Index from which tool results stay verbatim: the newest results that fit
 * {@link COMPRESSION_RECENT_TOOL_RESULT_CHARS}. Positional, so duplicate or
 * missing ids in synthetic input cannot exempt older results.
 */
const verbatimToolResultsFrom = (messages: UIChatMessage[]) => {
  let from = messages.length;
  let budget = COMPRESSION_RECENT_TOOL_RESULT_CHARS;

  for (let i = messages.length - 1; i >= 0 && budget > 0; i--) {
    const message = messages[i];
    if (message.role !== 'tool') continue;

    from = i;
    budget -= toolResultContent(message).length;
  }

  return from;
};

/**
 * Serialize messages for the compression summarizer.
 *
 * Unlike `chatHistoryPrompts`, this keeps which tools the assistant called and
 * with which arguments (previously dropped, so the summary only saw results), and
 * truncates older tool output and long arguments to keep the request small.
 * Reasoning is omitted on purpose: it is large, and visible text plus tool calls
 * already record what happened.
 */
export const compressionHistoryPrompts = (messages: UIChatMessage[]) => {
  const verbatimFrom = verbatimToolResultsFrom(messages);

  const lines = messages
    .map((message, index) => {
      switch (message.role) {
        case 'assistant': {
          return serializeAssistant(message);
        }
        case 'tool': {
          return serializeToolResult(message, index >= verbatimFrom);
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
