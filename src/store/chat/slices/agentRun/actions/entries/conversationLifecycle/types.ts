import type {
  ChatTopicMetadata,
  ConversationContext,
  SendMessageParams,
  SendMessageServerResponse,
} from '@lobechat/types';

import type { ChatInputEditor } from '@/features/ChatInput';

import type { SourceTopicDirectory } from './runCwd';

/**
 * Extended params for sendMessage with context
 */
export interface SendMessageWithContextParams extends SendMessageParams {
  browserSubmittedAt?: number;
  /**
   * Conversation context (required for cross-store usage)
   * Contains sessionId, topicId, and threadId
   */
  context: ConversationContext;
  /**
   * Editor owned by the calling ConversationProvider. Embedded conversations
   * must not fall back to ChatStore's global editor, which may belong to a
   * sibling panel. Pass `null` when the send is not backed by a composer editor
   * at all, so a failed send is not written into the global one.
   */
  inputEditor?: ChatInputEditor | null;
  /** Restore composer-owned context when sending fails before a message owns it. */
  onPreflightFailure?: () => void;
  /**
   * Called as soon as the backend reports a newly created topic id, so callers
   * with an isolated topic scope (e.g. Task Manager) can switch their UI to the
   * new topic while the AI response is still streaming.
   *
   * Only invoked when `context.isolatedTopic` is true; otherwise the store's
   * own `switchTopic` handles the transition on the global chat store.
   */
  onTopicCreated?: (topicId: string) => void | Promise<void>;
  /** Topic a new topic continues (a handoff): only its cwd carries over, never its CLI session. */
  sourceTopic?: SourceTopicDirectory;
}

/**
 * Result returned from sendMessage
 */
export interface SendMessageResult {
  /** The created assistant message ID */
  assistantMessageId: string;
  /** The created thread ID (if a new thread was created) */
  createdThreadId?: string;
  /** The created topic ID (if a new topic was created in this call) */
  createdTopicId?: string;
  /** The created user message ID */
  userMessageId: string;
}

export type SendMessageServerResponseMeta = SendMessageServerResponse & {
  __isPartialMessages?: boolean;
};

export interface OptimisticTopicPlaceholder {
  id: string;
  metadata?: ChatTopicMetadata;
  /** Pinned model snapshot — top-level `topics.model` column, not metadata. */
  model?: string;
  provider?: string;
  title: string;
}
