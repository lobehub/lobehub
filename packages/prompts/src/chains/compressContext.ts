import type { ChatStreamPayload, UIChatMessage } from '@lobechat/types';

import {
  buildCompressContextUserPrompt,
  compressContextSystemPrompt,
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
  { hasKeptRecentHistory }: CompressContextChainOptions = {},
): Partial<ChatStreamPayload> => {
  const hasExistingSummary = Boolean(existingSummary?.trim());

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
