import { formatSentAtTag } from '@lobechat/prompts';
import type { SentAtMetadata } from '@lobechat/types';

import { BaseEveryUserContentProvider } from '../base/BaseEveryUserContentProvider';
import type { Message, ProcessorOptions } from '../types';

export interface SentAtInjectorConfig {
  enabled?: boolean;
}

/**
 * Tells the model when each user message was sent.
 *
 * The server stamps `metadata.sentAt` (local time and timezone) when it
 * creates a user message, and every stamped message gets a `<sent_at>` tag.
 * The latest one is the current time; the earlier ones say how much time
 * passed between turns. The tag is rendered from the persisted row only, so a
 * message replayed from history reads the same and the prompt-cache prefix
 * holds. Messages written before the stamp existed carry no tag.
 */
export class SentAtInjector extends BaseEveryUserContentProvider {
  readonly name = 'SentAtInjector';

  constructor(
    private config: SentAtInjectorConfig = {},
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected buildContentForMessage(
    message: Message,
  ): { content: string; contextType: string } | null {
    if (!this.config.enabled) return null;

    const content = formatSentAtTag(message.metadata?.sentAt as SentAtMetadata | undefined);
    if (!content) return null;

    return { content, contextType: 'user_sent_at' };
  }
}
