import type { ChatStreamPayload, UIChatMessage } from '@lobechat/types';

import {
<<<<<<< HEAD
  buildCompressContextUserPrompt,
  compressContextSystemPrompt,
=======
  compressContextSystemPrompt,
  compressContextUserPrompt,
>>>>>>> origin/main
  compressionHistoryPrompts,
} from '../prompts';

export interface CompressContextChainOptions {
  /** Recent messages stay verbatim after the summary, outside `messages`. */
  hasKeptRecentHistory?: boolean;
}

/**
 * Chain for compressing conversation context into a summary
 * Used when conversation history exceeds token threshold
 *
 * @param existingSummary - Content of the summaries this one supersedes; several
 *   are joined oldest first. When present, the model updates them instead of
 *   writing a summary from scratch.
 */
export const chainCompressContext = (
  messages: UIChatMessage[],
  existingSummary?: string,
<<<<<<< HEAD
  { hasKeptRecentHistory }: CompressContextChainOptions = {},
): Partial<ChatStreamPayload> => {
  const hasExistingSummary = Boolean(existingSummary?.trim());
=======
): Partial<ChatStreamPayload> => ({
  messages: [
    {
      content: compressContextSystemPrompt,
      role: 'system',
    },
    {
      content: `${existingSummary ? `Existing conversation summary:\n${existingSummary}\n\nNew conversation history:\n` : ''}${compressionHistoryPrompts(messages)}
>>>>>>> origin/main

  return {
    messages: [
      {
        content: compressContextSystemPrompt,
        role: 'system',
      },
      {
        content: [
          hasExistingSummary && `<existing_summary>\n${existingSummary}\n</existing_summary>`,
          compressionHistoryPrompts(messages),
          buildCompressContextUserPrompt({ hasExistingSummary, hasKeptRecentHistory }),
        ]
          .filter(Boolean)
          .join('\n\n'),
        role: 'user',
      },
    ],
  };
};
