/**
 * Message group type
 * - parallel: multi-model parallel conversations
 * - compression: compressed message group
 */
export const MessageGroupType = {
  Parallel: 'parallel',
  Compression: 'compression',
} as const;

export type IMessageGroupType = (typeof MessageGroupType)[keyof typeof MessageGroupType];

/**
 * Resources the compressed history used through tools, extracted by the program
 * rather than the summarizer. Their contents left the context with the
 * compressed messages, so the model is pointed at them to re-read on demand.
 * Each list is ordered oldest to newest and capped.
 */
export interface CompressionResources {
  /** Files written, edited or moved into place */
  modifiedFiles?: string[];
  /** Files read but not modified */
  readFiles?: string[];
  /** Skills activated; their instructions were in the compressed tool results */
  skills?: string[];
  /** Web pages fetched or navigated to */
  urls?: string[];
}

/**
 * Metadata for compression type message groups
 */
export interface CompressionGroupMetadata {
  compressedAt?: string;
  compressedTokenCount?: number;
  // Compression info
  compressionStrategy?: 'summarize';

  endMessageId?: string;
  // UI state
  expanded?: boolean;
  /**
   * Client-only, on a pending group: it already sits right after the history it
   * folds (`/compact` over the whole topic), so the list must not lift it above
   * the last question.
   */
  keepPosition?: boolean;
  /** The run that wrote this summary, so a retry of its step can find it again. */
  operationId?: string;
  originalMessageCount?: number;

  // Statistics
  originalTokenCount?: number;
  pinnedMessageIds?: string[];
  /**
   * Files, URLs and skills from the compressed tool calls, merged with those of
   * the groups this one superseded. Shown to the model next to the summary, never
   * to the user.
   */
  resources?: CompressionResources;

  // Compression range
  startMessageId?: string;
  /**
   * Document ids whose historical read results were already withheld before
   * this compression summary was generated, so `content` never saw them.
   */
  withheldDocumentReads?: string[];
}

/**
 * Message group item
 */
export interface MessageGroupItem {
  clientId?: string | null;
  content?: string | null;
  createdAt: Date;
  description?: string | null;
  editorData?: any | null;

  id: string;
  parentGroupId?: string | null;

  parentMessageId?: string | null;
  // Metadata
  title?: string | null;
  topicId?: string | null;

  // Compression fields
  type?: IMessageGroupType | null;
  updatedAt: Date;
  userId: string;
}
