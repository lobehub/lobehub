import { z } from 'zod';

import type { GroundingSearch } from '../../search';
import { GroundingSearchSchema } from '../../search';
import type {
  ChatImageItem,
  ChatMessageError,
  ChatToolPayload,
  MessageMetadata,
  MessageToolCall,
  ModelReasoning,
  ModelUsage,
} from '../common';
import {
  ChatImageItemSchema,
  ChatMessageErrorSchema,
  ChatToolPayloadSchema,
  ClientMessageMetadataSchema,
  MessageToolCallSchema,
  ModelReasoningSchema,
  ModelUsageSchema,
} from '../common';
import type { UIChatMessage } from '../ui';

export interface QueryMessageParams {
  agentId?: string | null;
  /**
   * Round-cursor for loading older history: only rows strictly older than this
   * `(createdAt, id)` tuple are returned, newest-first windowed like the main
   * page. Callers pass the oldest already-loaded mainline message so pages join
   * contiguously; offset paging (`current`) is unused by the chat read path.
   */
  before?: { createdAt: Date; id: string };
  current?: number;
  /**
   * Return the original members of a compression group whose summary is still
   * being generated instead of the pending group node. A pending group only
   * carries the `...` placeholder until compression finalizes it; sending that
   * placeholder as history makes a run started mid-compression lose the
   * conversation it compressed. Model-facing history reads set this; UI reads
   * leave it off so they keep rendering the in-progress group. Finalized
   * groups are still returned only as their summary.
   */
  expandPendingCompressionGroups?: boolean;
  groupId?: string | null;
  /** Same opt-in as `includeFileWorks`, for `artboard` work summaries. */
  includeArtboardWorks?: boolean;
  /**
   * Opt-in for `file` work summaries embedded in the message payload. Absent →
   * the legacy set, so already-deployed clients (whose descriptor table lacks
   * `file`) never receive a `file` summary that would crash their works UI. New
   * clients set it. Ignored when `skipWorks` is set.
   */
  includeFileWorks?: boolean;
  /**
   * Leave a tool result body over 64 KB in the database: it comes back empty,
   * with its original length as `contentLength` and `payloadOmitted: 'render'`,
   * exactly what `projectToolViewModels` makes of any tool body. The card
   * fetches the stored payload when it opens (`message.getToolResultPayload`).
   * Only for readers that project every row they return; never for a read that
   * feeds a model context, which needs the body.
   */
  omitOversizedToolContent?: boolean;
  /**
   * Project away `reasoning.content` (and protocol replay fields like
   * `signature` / `responseItems`) in SQL for settled messages, keeping only
   * `duration`, `isMultimodal`, and `contentOmitted: true`. Opt-in for UI
   * list readers that lazy-load reasoning on expand (`message.getReasonings`).
   */
  omitReasoningContent?: boolean;
  pageSize?: number;
  sessionId?: string | null;
  /**
   * Load no compression-group member in full. A `compressedGroup` node keeps
   * its summary, every member id (`compressedOmittedIds`) and the members that
   * carry runtime state as flat `tool` rows, but no message content. A group
   * otherwise loads its newest 300 members in full, often most of a long
   * topic's bytes. For readers that use only the summary, such as the agent
   * runtime's model context.
   */
  skipCompressedMembers?: boolean;
  /**
   * Skip the Work-summary assembly (`message.works`). Mid-stream refetches
   * (tool_end / step_complete / step_start snapshots) set this so each tool
   * round doesn't re-run the per-type Work queries — works settle on the
   * initial page load and the terminal agent_runtime_end refetch instead.
   */
  skipWorks?: boolean;
  /**
   * Drop the oldest rows of an over-`pageSize` topic in multiples of this many
   * rows instead of keeping exactly the newest `pageSize`. The loaded window
   * then holds between `pageSize - stableHeadChunkSize + 1` and `pageSize` rows,
   * and its oldest row stays the same while the topic grows by fewer than
   * `stableHeadChunkSize` rows. For readers that send the window to a model on
   * every step, such as the agent runtime: a head that moves with every new
   * round invalidates the provider's prompt cache for the whole history. Must be
   * below `pageSize`; ignored for `before`/`current` paging.
   */
  stableHeadChunkSize?: number;
  threadId?: string | null;
  topicId?: string | null;
  /**
   * Select each tool row's `pluginState` already reduced, in SQL, by the keys
   * the UI view-model projection (`@lobechat/tool-view-model`) drops: command
   * output, document text, file bodies, grep matches, crawled page bodies.
   * Projecting the result gives exactly what projecting a full read gives, and
   * the model context never reads those keys. Only for readers whose UI
   * consumers all project, such as the agent runtime's protocol-2 step reads;
   * a client that renders unprojected rows would lose them.
   */
  viewModelPluginState?: boolean;
}

/**
 * Result type for createNewMessage
 * Contains both the created message ID and the full message list with grouping applied
 */
export interface CreateMessageResult {
  /**
   * The ID of the created message
   */
  id: string;

  /**
   * Complete message list with groupAssistantMessages transformation applied
   * This includes the newly created message and all existing messages in the session/topic
   */
  messages: UIChatMessage[];
}

/**
 * Result type for updateMessage
 * Contains success status and optional message list
 */
export interface UpdateMessageResult {
  /**
   * Updated message list (only present when success is true and sessionId/topicId provided)
   */
  messages?: UIChatMessage[];
  /**
   * Whether the update was successful
   */
  success: boolean;
}

export interface NewMessage {
  agentId?: string | null;
  clientId?: string | null;
  content?: string | null;
  createdAt?: Date;
  // optional because it has a default value
  error?: any | null;
  favorite?: boolean;
  id?: string;
  model?: string | null;
  observationId?: string | null;
  parentId?: string | null;
  provider?: string | null;
  quotaId?: string | null;
  // optional because it has a default function
  role: 'user' | 'system' | 'assistant' | 'tool' | 'task';
  // required because it's notNull
  sessionId?: string | null;
  threadId?: string | null;
  tools?: any | null;
  topicId?: string | null;
  traceId?: string | null;
  // optional because it's generated
  updatedAt?: Date;
  userId: string; // optional because it's generated
}

export interface UpdateMessageParams {
  content?: string;
  editorData?: Record<string, any> | null;
  error?: ChatMessageError | null;
  imageList?: ChatImageItem[];
  metadata?: MessageMetadata;
  model?: string;
  observationId?: string;
  provider?: string;
  reasoning?: ModelReasoning;
  role?: string;
  search?: GroundingSearch | null;
  toolCalls?: MessageToolCall[];
  tools?: ChatToolPayload[] | null;
  traceId?: string;
  /**
   * Token usage + cost, promoted out of `metadata.usage` into the dedicated
   * `usage` column. Writers may pass it top-level; the model also falls back to
   * `metadata.usage` so existing callers keep populating the column.
   */
  usage?: ModelUsage;
}

export interface NewMessageQueryParams {
  embeddingsId: string;
  messageId: string;
  rewriteQuery: string;
  userQuery: string;
}

// ========== Zod Schemas ========== //

export const UpdateMessageParamsSchema = z
  .object({
    content: z.string().optional(),
    editorData: z.record(z.string(), z.any()).nullish(),
    error: ChatMessageErrorSchema.nullish(),
    imageList: z.array(ChatImageItemSchema).optional(),
    metadata: ClientMessageMetadataSchema.optional(),
    model: z.string().optional(),
    observationId: z.string().optional(),
    provider: z.string().optional(),
    reasoning: ModelReasoningSchema.optional(),
    role: z.string().optional(),
    search: GroundingSearchSchema.nullish(),
    toolCalls: z.array(MessageToolCallSchema).optional(),
    tools: z.array(ChatToolPayloadSchema).nullish(),
    traceId: z.string().optional(),
    usage: ModelUsageSchema.optional(),
  })
  .passthrough();
