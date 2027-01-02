import { z } from 'zod';

import type { UploadFileItem } from '../../files';
import type { MessageSemanticSearchChunk } from '../../rag';
import type { FirstSendWorktree } from '../../topic';
import type { FollowUpBehavior } from '../../user/settings/general';
import type { WorkingDirConfig } from '../../workingDir';
import type { ChatMessageError } from '../common/base';
import { ChatMessageErrorSchema } from '../common/base';
import type {
  ContextSelection,
  ContextSelectionBase,
  ContextSelectionLineRange,
  ElementContextSelection,
} from '../common/contextSelection';
// Import for local use
import type { PageSelection } from '../common/pageSelection';
import type { ChatPluginPayload } from '../common/tools';
import { ToolInterventionSchema } from '../common/tools';
import type { UIChatMessage } from './chat';
import { SemanticSearchChunkSchema } from './rag';

export type CreateMessageRoleType =
  'user' | 'assistant' | 'tool' | 'task' | 'supervisor' | 'verify' | 'taskCallback';

export interface CreateMessageParams extends Partial<
  Omit<UIChatMessage, 'content' | 'role' | 'topicId' | 'chunksList'>
> {
  agentId?: string;
  /** Caller-provided key for idempotent persistence within one user scope. */
  clientId?: string;
  content: string;
  error?: ChatMessageError | null;
  fileChunks?: MessageSemanticSearchChunk[];
  files?: string[];
  groupId?: string;
  model?: string;
  provider?: string;
  role: CreateMessageRoleType;
  /**
   * @deprecated Use agentId instead
   */
  sessionId?: string;
  targetId?: string | null;
  threadId?: string | null;
  topicId?: string;
  traceId?: string;
}

/**
 * Parameters for creating a new message with full message list return
 * This type is completely independent from UIChatMessage to ensure clean API contract
 */
export interface CreateNewMessageParams {
  agentId: string;
  content: string;
  // ========== Error handling ==========
  error?: ChatMessageError | null;
  fileChunks?: MessageSemanticSearchChunk[];

  // ========== Content ==========
  files?: string[];
  groupId?: string;

  /** Caller-pre-allocated message id. Omitted → the DB generates one. */
  id?: string;
  // ========== Model info ==========
  model?: string;

  // ========== Grouping ==========
  parentId?: string;
  plugin?: ChatPluginPayload;
  provider?: string;

  // ========== Required fields ==========
  role: CreateMessageRoleType;
  targetId?: string | null;

  threadId?: string;

  // ========== Tool related ==========
  tool_call_id?: string;

  // ========== Context ==========
  topicId?: string;
  // ========== Metadata ==========
  traceId?: string;
}

export interface ChatContextContent extends ContextSelectionBase {
  /** Present when `source` is `element` — the picked DOM element's details. */
  element?: ElementContextSelection['element'];
  filePath?: string;
  language?: string;
  lineRange?: ContextSelectionLineRange;
  messageId?: string;
  pageId?: string;
  senderName?: string;
  side?: 'additions' | 'context' | 'deletions';
  source?: ContextSelection['source'];
  stepId?: string;
  stepNumber?: number;
  surrounding?: string;
  type: 'text';
  workingDirectory?: string;
  xml?: string;
}

// Re-export PageSelection from common for backwards compatibility
export type {
  CodeContextSelection,
  ContextSelection,
  ElementContextSelection,
  PageContextSelection,
} from '../common';
export {
  CodeContextSelectionSchema,
  ContextSelectionSchema,
  ElementContextSelectionSchema,
  PageContextSelectionSchema,
} from '../common';
export type { PageSelection } from '../common/pageSelection';
export { PageSelectionSchema } from '../common/pageSelection';

export interface SendMessageParams {
  /**
   * Additional contextual snippets (e.g., text selections) attached to the request.
   * @deprecated Use pageSelections instead for page editor selections
   */
  contexts?: ChatContextContent[];
  /**
   * Generic context selections attached to the message.
   * Page selections and code selections should both be represented here.
   */
  contextSelections?: ContextSelection[];
  /**
   * create a thread
   * @deprecated Use ConversationContext.newThread instead
   */
  createThread?: boolean;
  /** Lexical editor JSON state for rich text rendering */
  editorData?: Record<string, any>;
  files?: UploadFileItem[];
  /**
   * Create this worktree on the device after the server has accepted the first send.
   */
  firstSendWorktree?: FirstSendWorktree;
  /**
   * The Follow-up behavior of this one message when it is sent while a run is
   * going, instead of the user's setting (Cmd/Ctrl+Enter sends with the
   * opposite one). Unset: the setting decides.
   */
  followUpMode?: FollowUpBehavior;
  /**
   * Force the agent runtime regardless of the agent's local/cloud/hetero
   * config. Injected straight into `selectRuntimeType` as `parentRuntime`,
   * so it wins over every other signal. Used by task topics (which were
   * spawned server-side via `runTask`) to keep follow-up sends pinned to
   * the gateway path even if the user's global runtime preference is local.
   */
  forceRuntime?: 'client' | 'gateway' | 'hetero';
  /**
   *
   * https://github.com/lobehub/lobe-chat/pull/2086
   */
  isWelcomeQuestion?: boolean;
  message: string;

  /**
   * Display messages for the current conversation context.
   * If provided, sendMessage will use these messages instead of querying from store.
   * This decouples sendMessage from store selectors.
   */
  messages?: UIChatMessage[];
  /**
   * Additional metadata for the message (e.g., mentioned users)
   */
  metadata?: Record<string, any>;
  /** A checkout already prepared for this new topic by the Desktop client. */
  newTopicWorkingDirectory?: WorkingDirConfig;
  onlyAddUserMessage?: boolean;
  /**
   * Called once the send lifecycle owns the turn, either by persisting the user message or by
   * placing it in the current conversation queue. Transient UI can release local resources after
   * this acknowledgement because queued turns retain their uploaded file metadata.
   */
  onMessageAccepted?: () => void;
  /**
   * Called once the user message has been persisted, before the assistant run completes.
   * UI flows that own separate transient content use this acknowledgement to release it
   * without waiting for the full generation.
   */
  onMessagePersisted?: () => void;
  /**
   * ID of a pre-created local user message that the formal send lifecycle should adopt in place.
   * This keeps an optimistic row stable while replacing its local preview with uploaded media.
   */
  optimisticUserMessageId?: string;
  /**
   * Page selections attached to the message (for Ask AI functionality)
   * These will be persisted to the database and injected via context-engine
   */
  pageSelections?: PageSelection[];
  /**
   * Parent message ID for the new message.
   * If not provided, will be calculated from messages list.
   */
  parentId?: string;
  /**
   * Send a separate turn without consuming or clearing the active composer.
   * Voice messages use this so the current text draft and pending attachments
   * remain available after the audio-only turn is dispatched.
   */
  preserveComposer?: boolean;
  /**
   * The head of a queue sent one message per turn (Follow-up behavior: Queue).
   * The rest of that queue waits behind this send instead of joining it.
   */
  queueHead?: boolean;
  /**
   * Cancels the send before the conversation lifecycle accepts ownership of the turn.
   * Once `onMessageAccepted` fires, later aborts are ignored and the existing runtime Stop flow
   * owns any subsequent model execution.
   */
  signal?: AbortSignal;
}

// ========== Zod Schemas ========== //

const UIMessageRoleTypeSchema = z.enum([
  'user',
  'assistant',
  'tool',
  'task',
  'supervisor',
  'taskCallback',
]);

const ChatPluginPayloadSchema = z.object({
  apiName: z.string(),
  arguments: z.string(),
  identifier: z.string(),
  type: z.string(),
});

export const CreateNewMessageParamsSchema = z
  .object({
    // Required fields
    role: UIMessageRoleTypeSchema,
    content: z.string(),
    // Caller-pre-allocated id (e.g. the subagent run coordinator assigns ids up
    // front so parentId chains resolve without a create→backfill round-trip).
    // Omitted → the DB generates one.
    id: z.string().optional(),
    // agentId is required, but can be resolved from sessionId in the router
    agentId: z.string().optional(),
    /**
     * @deprecated Use agentId instead. Will be resolved to agentId in the router.
     */
    sessionId: z.string().nullish(),
    // Tool related
    tool_call_id: z.string().optional(),
    plugin: ChatPluginPayloadSchema.optional(),
    // Grouping
    parentId: z.string().optional(),
    groupId: z.string().nullish(),
    // Context
    topicId: z.string().nullish(),
    threadId: z.string().nullish(),
    targetId: z.string().nullish(),
    // Model info
    model: z.string().nullish(),
    provider: z.string().nullish(),
    // Content
    files: z.array(z.string()).optional(),
    // Error handling
    error: ChatMessageErrorSchema.nullish(),
    // Metadata
    traceId: z.string().optional(),
    fileChunks: z.array(SemanticSearchChunkSchema).optional(),
  })
  .passthrough();

export const UpdateMessagePluginSchema = z.object({
  id: z.string().optional(),
  toolCallId: z.string().optional(),
  type: z.string().optional(),
  intervention: ToolInterventionSchema.optional(),
  apiName: z.string().optional(),
  arguments: z.string().optional(),
  identifier: z.string().optional(),
  state: z.any().optional(),
  error: z.any().optional(),
  clientId: z.string().optional(),
  userId: z.string().optional(),
});
