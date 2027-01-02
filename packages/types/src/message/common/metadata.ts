import { z } from 'zod';

import { RequestTrigger } from '../../agentRuntime';
import type { ConversationMode } from '../../topic';
import type {
  UserMemoryEntityResolveStatus,
  UserMemoryEntityType,
  UserMemoryVisibility,
} from '../../userMemory';
import type { WorkRegistrationIntent } from '../../work';
import type { MessageContextAccounting } from './contextAccounting';
import { MessageContextAccountingSchema } from './contextAccounting';
import type { ContextReplaySnapshot } from './contextReplay';
import { ContextReplaySnapshotSchema } from './contextReplay';
import type { ContextSelection } from './contextSelection';
import { ContextSelectionSchema } from './contextSelection';
import type { PageSelection } from './pageSelection';
import { PageSelectionSchema } from './pageSelection';
import type { MessagePromptCache } from './promptCache';
import { MessagePromptCacheSchema } from './promptCache';

const ToolWorkRegistrationSchema: z.ZodType<WorkRegistrationIntent> = z.union([
  z.object({
    action: z.enum(['create', 'update', 'delete']),
    changeType: z.enum(['created', 'updated']).optional(),
    targets: z.array(
      z.object({ taskId: z.string().optional(), taskIdentifier: z.string().optional() }),
    ),
    type: z.literal('task'),
  }),
  z.object({
    args: z.record(z.string(), z.unknown()).optional(),
    data: z.unknown(),
    provider: z.string(),
    toolName: z.string(),
    type: z.literal('skill'),
  }),
  z.object({
    action: z.literal('register'),
    document: z.object({
      agentDocumentId: z.string().nullish(),
      agentId: z.string().nullish(),
      description: z.string().nullish(),
      documentId: z.string(),
      changeType: z.enum(['created', 'updated']),
      toolName: z.string(),
    }),
    type: z.literal('document'),
  }),
  z.object({
    action: z.literal('delete'),
    document: z.object({
      agentDocumentId: z.string().nullish(),
      agentId: z.string().nullish(),
      documentId: z.string(),
    }),
    type: z.literal('document'),
  }),
  z.object({
    action: z.literal('register'),
    canvas: z.object({
      canvasId: z.string(),
      description: z.string().nullish(),
      title: z.string(),
      toolName: z.string(),
      metadata: z.object({
        entry: z.string(),
        fileCount: z.number(),
        manifestKey: z.string(),
        runtimeMajor: z.number(),
        totalSize: z.number(),
      }),
    }),
    type: z.literal('canvas'),
  }),
]);

const LocalSystemToolSnapshotSchema = z.object({
  apiName: z.enum(['readFile', 'listFiles', 'readLocalFile', 'listLocalFiles']),
  arguments: z.record(z.string(), z.unknown()),
  capturedAt: z.string(),
  content: z.string().nullable(),
  error: z.unknown().optional(),
  identifier: z.literal('lobe-local-system'),
  result: z.unknown().optional(),
  snapshotId: z.string(),
  state: z.unknown().optional(),
  success: z.boolean(),
  toolCallId: z.string(),
});

export interface LocalSystemToolSnapshot {
  apiName: 'readFile' | 'listFiles' | 'readLocalFile' | 'listLocalFiles';
  arguments: Record<string, unknown>;
  capturedAt: string;
  content: string | null;
  error?: unknown;
  identifier: 'lobe-local-system';
  result?: unknown;
  snapshotId: string;
  state?: unknown;
  success: boolean;
  toolCallId: string;
}

export interface ModelTokensUsage {
  // Prediction tokens
  acceptedPredictionTokens?: number;
  /**
   * Total input audio tokens for the request. This is a modality breakdown, not
   * a cache-miss count.
   */
  inputAudioTokens?: number;
  /**
   * Cached audio tokens for the request.
   */
  inputCachedAudioTokens?: number;
  /**
   * Cached image tokens for the request.
   */
  inputCachedImageTokens?: number;
  /**
   * Cached text tokens for the request.
   */
  inputCachedTextTokens?: number;
  // Input tokens breakdown
  /**
   * user prompt input
   */
  // Input cache tokens
  inputCachedTokens?: number;
  /**
   * Cached video tokens for the request.
   */
  inputCachedVideoTokens?: number;

  inputCacheMissTokens?: number;
  /**
   * Input text characters, billed through `millionCharacters` pricing units
   * (e.g. character-billed text-to-speech models).
   */
  inputCharacters?: number;
  /**
   * currently only pplx has citation_tokens
   */
  inputCitationTokens?: number;
  /**
   * Total user prompt image tokens for the request. This is a modality
   * breakdown, not a cache-miss count.
   */
  inputImageTokens?: number;
  /**
   * Total user prompt text tokens for the request. This is a modality
   * breakdown, not a cache-miss count.
   */
  inputTextTokens?: number;
  /**
   * tool use prompt tokens (Google AI / Vertex AI)
   */
  inputToolTokens?: number;

  /**
   * Total user prompt video tokens for the request. This is a modality
   * breakdown, not a cache-miss count.
   */
  inputVideoTokens?: number;
  inputWriteCacheTokens?: number;
  /**
   * The part of `inputWriteCacheTokens` written with a 1-hour TTL, which costs more than the
   * default 5-minute one. Absent when the request wrote no 1-hour entry.
   */
  inputWriteCacheTokens1h?: number;
  outputAudioTokens?: number;
  outputImageTokens?: number;
  outputReasoningTokens?: number;

  // Output tokens breakdown
  outputTextTokens?: number;
  /**
   * Generated video tokens, billed through the `videoGeneration` pricing unit.
   */
  outputVideoTokens?: number;
  rejectedPredictionTokens?: number;

  // Total tokens
  // TODO: make all following fields required
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalTokens?: number;
}

export const ModelUsageSchema = z.object({
  // Input tokens breakdown
  inputCachedTokens: z.number().optional(),
  inputCacheMissTokens: z.number().optional(),
  inputWriteCacheTokens: z.number().optional(),
  inputWriteCacheTokens1h: z.number().optional(),
  inputCachedTextTokens: z.number().optional(),
  inputCachedImageTokens: z.number().optional(),
  inputCachedAudioTokens: z.number().optional(),
  inputCachedVideoTokens: z.number().optional(),
  inputTextTokens: z.number().optional(),
  inputImageTokens: z.number().optional(),
  inputAudioTokens: z.number().optional(),
  inputVideoTokens: z.number().optional(),
  inputCitationTokens: z.number().optional(),
  inputToolTokens: z.number().optional(),
  inputCharacters: z.number().optional(),

  // Output tokens breakdown
  outputTextTokens: z.number().optional(),
  outputImageTokens: z.number().optional(),
  outputAudioTokens: z.number().optional(),
  outputReasoningTokens: z.number().optional(),
  outputVideoTokens: z.number().optional(),

  // Prediction tokens
  acceptedPredictionTokens: z.number().optional(),
  rejectedPredictionTokens: z.number().optional(),

  // Total tokens
  totalInputTokens: z.number().optional(),
  totalOutputTokens: z.number().optional(),
  totalTokens: z.number().optional(),

  // Cost
  cost: z.number().optional(),

  // Provider-native subscription credits (e.g. Qoder), separate from USD cost
  credits: z.number().optional(),
});

export const ModelPerformanceSchema = z.object({
  tps: z.number().optional(),
  ttft: z.number().optional(),
  duration: z.number().optional(),
  latency: z.number().optional(),
});

// ============ Emoji Reaction ============ //

export interface EmojiReaction {
  count: number;
  emoji: string;
  users: string[];
}

export const EmojiReactionSchema = z.object({
  emoji: z.string(),
  count: z.number(),
  users: z.array(z.string()),
});

export const MessageSignalSchema = z.object({
  sequence: z.number().optional(),
  sourceToolCallId: z.string(),
  sourceToolName: z.string(),
  taskStatus: z.enum(['completed', 'failed', 'stopped']).optional(),
  taskSummary: z.string().optional(),
  type: z.enum(['tool-stdout', 'tool-callback', 'task-completion']),
});

export const MessageMcpAppSourceSchema = z.object({
  identifier: z.string(),
});

export const MessageSubAgentCallbackSchema = z.object({
  agentId: z.string().optional(),
  name: z.string(),
  status: z.enum(['completed', 'error']),
  threadId: z.string(),
});

export const MessageTaskCallbackSchema = z.object({
  // Task identifier (e.g. `T-42`) for the card header + jump link.
  identifier: z.string(),
  // Terminal outcome of the task run that produced this callback.
  reason: z.enum(['done', 'error', 'interrupted']),
  // The task id (jump target → task detail).
  taskId: z.string(),
  // The completed task topic, for an optional "view run" link.
  topicId: z.string().optional(),
});

export const MessageWorkMetadataSchema = z.object({
  rootOperationId: z.string().min(1),
  userMessageId: z.string().optional(),
});

export const AgentDispatchMetadataSchema = z.object({
  kind: z.enum(['callAgent']),
  visibility: z.literal('internal'),
});

export interface AgentDispatchMetadata {
  kind: 'callAgent';
  visibility: 'internal';
}

/**
 * A multi-member group-management call (`executeAgentTasks`, `broadcast`) parks
 * the supervisor on one group tool message and writes one `role: 'tool'` anchor
 * per member under it. The server backfills an anchor when its member finishes,
 * and the supervisor resumes once every anchor is filled. An isolated member's
 * thread uses its anchor as `sourceMessageId`.
 *
 * Anchors are bookkeeping, not tool calls of their own: no assistant lists them
 * in `tools[]`, so the reader must hide them instead of rendering orphan tool
 * calls.
 */
export interface GroupMemberAnchorMetadata {
  /** The member's agent id. */
  agentId: string;
  /** Position of the member in the call's `tasks` / `agentIds`. */
  index: number;
}

/** Legacy anchors (written before the marker) only carry this tool_call_id suffix. */
const LEGACY_GROUP_MEMBER_ANCHOR_CALL_ID = /::m(\d+)$/;

interface GroupMemberAnchorCandidate {
  metadata?: { groupMemberAnchor?: GroupMemberAnchorMetadata } | null;
  role: string;
  tool_call_id?: string | null;
}

/**
 * Member index of a group-member anchor row, or `undefined` when the row is not
 * one. Rows written before the `groupMemberAnchor` marker are recognized by
 * their `::m<index>` tool_call_id suffix under a `role: 'tool'` parent.
 */
export const getGroupMemberAnchorIndex = (
  message: GroupMemberAnchorCandidate,
  parentRole?: string,
): number | undefined => {
  if (message.role !== 'tool') return;
  const marker = message.metadata?.groupMemberAnchor;
  if (marker) return marker.index;
  if (parentRole !== 'tool') return;
  const legacy = message.tool_call_id?.match(LEGACY_GROUP_MEMBER_ANCHOR_CALL_ID);
  return legacy ? Number(legacy[1]) : undefined;
};

/**
 * The agent that authored a user turn on another agent's behalf (agent → agent
 * dispatch: a sibling agent calling `lh agent run`). Such rows are persisted
 * inside the RECEIVING agent's conversation, where the joined `sender` is the
 * human owner — so without this block the bubble reads as if the user typed it
 * themselves. The server reads it from the OPERATION that launched the run, and
 * the UI shows it as the author, using `topicAgentId` + `topicId` to jump back
 * to where the run was launched.
 */
export interface AgentSenderMetadata {
  /**
   * The agent that ran the launching turn — the AUTHOR of this message. Taken
   * from the operation's own agent, which is not always the topic's owner: a
   * heterogeneous `callSubAgent` child executes in an isolation thread **on its
   * spawner's topic**, so the child sends while the topic belongs to the parent.
   */
  agentId: string;
  /** Sending agent's avatar at send time; snapshotted so a later delete can't blank the bubble. */
  avatar?: string;
  /**
   * The group conversation the launching turn ran in, when it ran in one rather
   * than in a one-to-one topic. A group's turns are routed under
   * `/group/<chatGroupId>/<topicId>`; the agent route would open the supervisor's
   * own conversation instead of the group the turn actually came from.
   */
  chatGroupId?: string;
  /**
   * How many agent → agent sends in a row led to this message: 1 when the
   * sending turn was started by a person, one more than the message that
   * started the sending turn otherwise. The server refuses a send past
   * `MAX_AGENT_RELAY_HOPS`, so two agents cannot keep waking each other.
   */
  hop?: number;
  /** Sending agent's personal name at send time; resolve the label with `agentDisplayName`. */
  name?: string;
  /**
   * The thread the launching turn ran in, reopened with `?portalThread=<id>`.
   * Without it the link lands on the topic's main transcript, which is not where
   * the turn happened.
   */
  threadId?: string;
  /** Sending agent's role title at send time; the fallback label when it has no name. */
  title?: string;
  /**
   * The agent that OWNS `topicId`, when it is not `agentId`. The jump-back link
   * targets `/agent/<topicAgentId>/<topicId>` — only the topic's own agent has
   * that conversation, so a sub-agent sender must not become the link's segment.
   */
  topicAgentId?: string;
  /** The topic the run was launched from, for jumping back. */
  topicId?: string;
  /**
   * The source topic's own name at send time. Snapshotted rather than looked up
   * because the source topic belongs to ANOTHER agent's conversation, so the
   * receiving side's topic list does not carry it.
   */
  topicTitle?: string;
}

export const AgentSenderMetadataSchema = z.object({
  agentId: z.string(),
  avatar: z.string().optional(),
  chatGroupId: z.string().optional(),
  hop: z.number().int().positive().optional(),
  name: z.string().optional(),
  threadId: z.string().optional(),
  title: z.string().optional(),
  topicAgentId: z.string().optional(),
  topicId: z.string().optional(),
  topicTitle: z.string().optional(),
});

/**
 * Where a server-injected user turn came from when no human typed it: a
 * provider event (GitHub CI failure, review feedback, …) that woke the
 * agent. Rendered as a badge on the bubble and usable as a filter key.
 */
export interface ExternalOriginMetadata {
  /** What happened, in the provider's event vocabulary (`ci_failed`, `review_changes_requested`, …). */
  kind: string;
  /** Human label of the resource, e.g. `lobehub/lobehub#19728`. */
  label: string;
  /** Provider id, e.g. `github`. */
  provider: string;
  /** LobeHub-side id of the tracked resource (`scm_change_requests.id`), for lookups. */
  resourceId?: string;
  /** Link to the provider resource. */
  url?: string;
}

export const ExternalOriginMetadataSchema = z.object({
  kind: z.string(),
  label: z.string(),
  provider: z.string(),
  resourceId: z.string().optional(),
  url: z.string().optional(),
});

/**
 * The user's registered device a user message was sent from (a desktop app
 * connected to the device gateway). Written only by the server after it checks
 * the device belongs to the sender; the `auto` execution target routes to it
 * and the context engine tells the model which machine the user is on.
 */
export interface SourceDeviceMetadata {
  /** Gateway device id. */
  id: string;
  /** Display name: the user-set alias, else the hostname. */
  name?: string;
  /** OS platform, e.g. `darwin`, `win32`, `linux`. */
  platform?: string;
}

export const SourceDeviceMetadataSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  platform: z.string().optional(),
});

/**
 * When the user sent a message, in the timezone they were in. Stamped by the
 * server when it creates the user message, so the context engine renders the
 * same `<sent_at>` tag every time the message is replayed from history.
 */
export interface SentAtMetadata {
  /** Local wall-clock time with its UTC offset, e.g. `2026-12-11T23:52:07+08:00`. */
  time: string;
  /** IANA timezone the time is rendered in, e.g. `Asia/Shanghai`. */
  timezone: string;
}

export const SentAtMetadataSchema = z.object({
  time: z.string(),
  timezone: z.string(),
});

export const BotSenderMetadataSchema = z.object({
  avatar: z.string().optional(),
  fullName: z.string().optional(),
  id: z.string(),
  platform: z.string(),
  username: z.string().optional(),
});

/**
 * The real platform author of a user message that arrived through a bot
 * channel (Feishu, Discord, Slack, …). Such rows are inserted under the bot
 * OWNER's `userId`, so the joined `sender` is the owner — this block carries
 * the identity the UI should show instead.
 */
export interface BotSenderMetadata {
  /** Absolute avatar URL when the platform exposes one. */
  avatar?: string;
  /** Platform display name / nickname. */
  fullName?: string;
  /** Platform user id (Feishu open_id, Discord snowflake, …). */
  id: string;
  /** Bot platform identifier, e.g. `feishu`, `discord`. */
  platform: string;
  /** Platform handle when distinct from the display name. */
  username?: string;
}

const MessageGlossaryEntitySnapshotSchema = z.object({
  aiGenerated: z.boolean().optional(),
  aliases: z.array(z.string()).optional(),
  description: z.string().nullable().optional(),
  id: z.string(),
  name: z.string(),
  shortDefinition: z.string().nullable().optional(),
  type: z.enum([
    'self',
    'person',
    'org',
    'customer',
    'investor',
    'product',
    'repo',
    'project',
    'place',
    'concept',
    'term',
    'other',
  ]),
  url: z.string().nullable().optional(),
  visibility: z.enum(['private', 'public']),
});

export const MessageGlossaryRefSchema = z.object({
  entities: z.array(MessageGlossaryEntitySnapshotSchema),
  input: z.string(),
  normalized: z.string(),
  resolvedAt: z.string(),
  status: z.enum(['resolved', 'ambiguous', 'wrong_name', 'not_found']),
});

export const MessageMetadataSchema = ModelUsageSchema.merge(ModelPerformanceSchema).extend({
  glossaryRefs: z.record(z.string(), MessageGlossaryRefSchema).optional(),
  contextReplay: ContextReplaySnapshotSchema.optional(),
  conversationMode: z.enum(['agent', 'chat']).optional(),
  botSender: BotSenderMetadataSchema.optional(),
  externalOrigin: ExternalOriginMetadataSchema.optional(),
  agentDispatch: AgentDispatchMetadataSchema.optional(),
  agentSender: AgentSenderMetadataSchema.optional(),
  collapsed: z.boolean().optional(),
  // Server-computed estimate of the request behind an assistant message. Listed
  // so client-runtime writes through UpdateMessageParamsSchema keep it.
  contextAccounting: MessageContextAccountingSchema.optional(),
  // Server-written prompt-cache lifetime of the request behind an assistant message.
  promptCache: MessagePromptCacheSchema.optional(),
  contextSelections: z.array(ContextSelectionSchema).optional(),
  // Hetero-agent (Claude Code) per-message provenance. Listed here so zod does
  // NOT strip them from writes going through UpdateMessageParamsSchema /
  // CreateMessageParamsSchema (the renderer executor's `messageService` path).
  heteroMessageId: z.string().optional(),
  codexTurnId: z.string().optional(),
  heteroSessionId: z.string().optional(),
  // Durable watermark for replace-only heterogeneous tool-state snapshots.
  // The pair is scoped by operation so a later run may restart seq at 1.
  heterogeneousToolStateOperationId: z.string().optional(),
  heterogeneousToolStateSeq: z.number().int().positive().optional(),
  inspectExpanded: z.boolean().optional(),
  isMultimodal: z.boolean().optional(),
  isSupervisor: z.boolean().optional(),
  localSystemToolSnapshots: z.array(LocalSystemToolSnapshotSchema).optional(),
  // User message an MCP App view posted; its bubble names that view.
  mcpAppSource: MessageMcpAppSourceSchema.optional(),
  // Creation provenance (agent operation that produced this message). Listed
  // here so zod does NOT strip the runtime's stamp from writes going through
  // CreateMessageParamsSchema / UpdateMessageParamsSchema.
  operationId: z.string().min(1).optional(),
  orchestrationRole: z.enum(['supervisor', 'member']).optional(),
  pageSelections: z.array(PageSelectionSchema).optional(),
  // Canonical nested shape — flat fields above are deprecated. Must be listed
  // here so zod doesn't strip them from writes going through UpdateMessageParamsSchema
  // (e.g. messageService.updateMessage, used by the heterogeneous-agent executor).
  performance: ModelPerformanceSchema.optional(),
  reactions: z.array(EmojiReactionSchema).optional(),
  scope: z.string().optional(),
  selectedSkillIds: z.array(z.string()).optional(),
  selectedToolIds: z.array(z.string()).optional(),
  // External-signal lineage for Monitor-style callback turns ().
  signal: MessageSignalSchema.optional(),
  sentAt: SentAtMetadataSchema.optional(),
  sourceDevice: SourceDeviceMetadataSchema.optional(),
  steer: z.boolean().optional(),
  steerOperationId: z.string().nullish(),
  // User message carrying a background sub-agent's answer back to its parent;
  // its sender is that sub-agent.
  subAgentCallback: MessageSubAgentCallbackSchema.optional(),
  subAgentId: z.string().optional(),
  // role='taskCallback' card: which task delivered its handoff back to this
  // conversation, and the run outcome. The card header + jump link read this.
  taskCallback: MessageTaskCallbackSchema.optional(),
  toolExecutionTimeMs: z.number().optional(),
  toolResultSuccess: z.boolean().optional(),
  toolResultStop: z.boolean().optional(),
  toolWorkRegistration: ToolWorkRegistrationSchema.optional(),
  trigger: z.nativeEnum(RequestTrigger).optional(),
  // role='verify' card: which Agent Run (agent_operations.id) it renders.
  verifyOperationId: z.string().optional(),
  verifyRound: z.number().optional(),
  work: MessageWorkMetadataSchema.optional(),
  // @deprecated token usage moved to the top-level `usage` column. Still listed
  // so zod doesn't strip `metadata.usage` from legacy writes during migration.
  usage: ModelUsageSchema.optional(),
});

/** A client's steered message joined no run on the server; see `MessageMetadata.steerOperationId`. */
const markClientSteer = <T extends { steer?: unknown }>(
  metadata: T,
): T & Pick<MessageMetadata, 'steerOperationId'> =>
  metadata.steer ? { ...metadata, steerOperationId: null } : metadata;

/**
 * `agentSender` is written only by the server, from a verified source operation
 * (see `resolveAgentSenderFromOperation`), and the renderer trusts it over the
 * persisted human sender. A client-supplied copy would let any caller make a
 * message read as another agent's, so client-writable inputs drop it.
 * `sourceDevice` is server-owned for the same reason: it routes `auto` runs,
 * so a client copy could point a run at a device the sender does not own.
 * `sentAt` is the server's clock at send time; a client copy could tell the
 * model a message was sent at another time.
 * `steerOperationId` puts a message into the requests of a running operation; only
 * the server adds messages to one, so what a client marks as `steer` names none.
 */
export const ClientMessageMetadataSchema = MessageMetadataSchema.omit({
  agentSender: true,
  conversationMode: true,
  contextReplay: true,
  sentAt: true,
  sourceDevice: true,
  steerOperationId: true,
}).transform(markClientSteer);

/** Drops server-owned blocks from metadata a client sent untyped (passthrough / record inputs). */
export const omitServerOwnedMessageMetadata = <T>(metadata: T): T => {
  if (
    !metadata ||
    typeof metadata !== 'object' ||
    !(
      'agentSender' in metadata ||
      'conversationMode' in metadata ||
      'contextReplay' in metadata ||
      'sentAt' in metadata ||
      'sourceDevice' in metadata ||
      'steer' in metadata ||
      'steerOperationId' in metadata
    )
  )
    return metadata;
  const {
    agentSender: _agentSender,
    conversationMode: _conversationMode,
    contextReplay: _contextReplay,
    sentAt: _sentAt,
    sourceDevice: _sourceDevice,
    steerOperationId: _steerOperationId,
    ...rest
  } = metadata as Record<string, unknown>;
  return markClientSteer(rest) as T;
};

export interface ModelUsage extends ModelTokensUsage {
  /**
   * dollar
   */
  cost?: number;
  /**
   * Provider-native subscription credits consumed (e.g. Qoder), for runs whose
   * CLI reports credits instead of token counts. Not USD — separate from
   * `cost` so spend math never mixes units.
   */
  credits?: number;
}

export interface ModelPerformance {
  /**
   * from output start to output finish (ms)
   */
  duration?: number;
  /**
   * from input start to output finish (ms)
   */
  latency?: number;
  /**
   * tokens per second
   */
  tps?: number;
  /**
   * time to first token (ms)
   */
  ttft?: number;
}

export interface MessageGlossaryEntitySnapshot {
  aiGenerated?: boolean;
  aliases?: string[];
  description?: string | null;
  id: string;
  name: string;
  shortDefinition?: string | null;
  type: UserMemoryEntityType;
  url?: string | null;
  visibility: UserMemoryVisibility;
}

/**
 * Persisted resolution snapshot for a `[[term]]` wikilink inside a message, keyed by normalized
 * term name under `message.metadata.glossaryRefs` to avoid re-resolving on every render.
 */
export interface MessageGlossaryRef {
  entities: MessageGlossaryEntitySnapshot[];
  input: string;
  normalized: string;
  resolvedAt: string;
  status: UserMemoryEntityResolveStatus;
}

export interface MessageMetadata {
  // ───────────────────────────────────────────────────────────────
  // Token usage + performance fields — DEPRECATED flat shape.
  // Token usage now lives in the dedicated top-level `usage` column
  // (`UIChatMessage.usage`); performance still lives in `metadata.performance`.
  // These flat fields (and the nested `metadata.usage` below) are kept so legacy
  // reads still type-check during migration; writers should stop populating them.
  // ───────────────────────────────────────────────────────────────
  /** @deprecated use the top-level message `usage` field instead */
  acceptedPredictionTokens?: number;
  activeBranchIndex?: number;
  activeColumn?: boolean;
  /**
   * Marks a `role: 'tool'` message (a group broadcast tool call) as an
   * AgentCouncil: its member responses render as one parallel-streaming block.
   */
  agentCouncil?: boolean;
  /**
   * Explicit transport semantics for an internal cross-agent dispatch turn.
   * Renderers consume this marker instead of inferring intent from the message tree.
   */
  agentDispatch?: AgentDispatchMetadata;
  /**
   * Sending agent of an agent → agent turn; see `AgentSenderMetadata`.
   */
  agentSender?: AgentSenderMetadata;
  /**
   * Real platform author of a bot-channel user message; see `BotSenderMetadata`.
   */
  botSender?: BotSenderMetadata;
  /** Native Codex turn, distinct from an assistant item inside that turn. */
  codexTurnId?: string;
  /**
   * Message collapse state
   * true: collapsed, false/undefined: expanded
   */
  collapsed?: boolean;
  compare?: boolean;
  /**
   * Estimated token accounting of the request that produced this assistant
   * message (system messages, `tools` array and every message part), written
   * by the agent runtime. The chat input's context breakdown reads the latest
   * one; see {@link MessageContextAccounting}.
   */
  contextAccounting?: MessageContextAccounting;
  /** Private runtime input delta committed before this assistant generation. */
  contextReplay?: ContextReplaySnapshot;
  /**
   * Generic context selections attached to user messages.
   * Page selections remain mirrored in `pageSelections` for compatibility.
   */
  contextSelections?: ContextSelection[];
  /** Server-confirmed mode of the user turn, independent of model capabilities. */
  conversationMode?: ConversationMode;
  /**
   * This row is a DUPLICATED transcript (agent/group copy, workspace import),
   * not a generation event in its current scope: the tokens were consumed by
   * the source, so usage REPORTS exclude it. The row keeps its own token/cost
   * figures — they describe the generation the transcript records, and the
   * chat UI and context engine read them — so this marker is the only thing
   * separating "what this scope spent" from "what this transcript shows".
   */
  copied?: boolean;
  /** @deprecated use the top-level message `usage` field instead */
  cost?: number;
  /** @deprecated use `metadata.performance` instead */
  duration?: number;
  /**
   * Where the model request behind this message ran. `client`: the server
   * relayed it to the user's device (a local model only that device can
   * reach), so the platform neither paid for nor billed it. Absent: the server.
   */
  executionSite?: 'client';
  /**
   * The provider event that produced this server-injected user turn
   * (GitHub CI failure, review feedback, …). See {@link ExternalOriginMetadata}.
   */
  externalOrigin?: ExternalOriginMetadata;
  finishType?: string;
  /**
   * Cached `[[term]]` glossary resolution snapshots keyed by normalized term name.
   * Hydrates chips immediately without re-querying; stale entries revalidate lazily on open.
   */
  glossaryRefs?: Record<string, MessageGlossaryRef>;
  /**
   * Marks a `role: 'tool'` row as one member's completion anchor under a
   * multi-member group-management tool call. See {@link GroupMemberAnchorMetadata}.
   */
  groupMemberAnchor?: GroupMemberAnchorMetadata;
  /** Operation owning the durable heterogeneous tool-state watermark. */
  heterogeneousToolStateOperationId?: string;
  /** Last persisted replace-snapshot sequence for this tool message. */
  heterogeneousToolStateSeq?: number;
  /**
   * The native id of this message inside the hetero agent (Claude Code /
   * Codex) that produced it — forensic provenance tying a row back to its
   * source.
   *
   * - live runs: the CC API `message.id` of the turn (all the stream exposes),
   *   stamped by the server persistence handler and the renderer executor
   * - imported transcripts: the record's own id in the source file (CC session
   *   record `uuid`; codex call item `fc_...` / `ctc_...` id)
   */
  heteroMessageId?: string;
  /**
   * The CC-native session id this hetero-agent message was produced under.
   * `topic.metadata.heteroSessionId` keeps only the single latest value (written
   * at run end); this per-message copy lets a diff pinpoint the exact row where
   * CC forked to a new session — the signal for a lost-`--resume` "session break".
   */
  heteroSessionId?: string;
  /** @deprecated use the top-level message `usage` field instead */
  inputAudioTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputCachedAudioTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputCachedImageTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputCachedTextTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputCachedTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputCachedVideoTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputCacheMissTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputCitationTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputImageTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputTextTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputToolTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputVideoTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  inputWriteCacheTokens?: number;
  /**
   * Tool inspect expanded state
   * true: expanded, false/undefined: collapsed
   */
  inspectExpanded?: boolean;
  /**
   * Task instruction (for role='task' messages)
   * The instruction given by supervisor to the agent
   * Thread's sourceMessageId links back to this message for status tracking
   */
  instruction?: string;
  /**
   * The run was stopped while generating this assistant turn. Set by the server
   * runtime, including on a placeholder stopped before its first output.
   */
  interruptedMidStream?: boolean;
  /**
   * Flag indicating if message content is multimodal (serialized MessageContentPart[])
   */
  isMultimodal?: boolean;
  /**
   * Flag indicating if message is from the Supervisor agent in group orchestration
   * Used by conversation-flow to transform role to 'supervisor' for UI rendering
   */
  isSupervisor?: boolean;
  /** @deprecated use `metadata.performance` instead */
  latency?: number;
  /**
   * Local-system tool snapshots materialized when the user sent @file mentions.
   */
  localSystemToolSnapshots?: LocalSystemToolSnapshot[];

  /**
   * Present on a user message an MCP App view posted into the conversation
   * (`ui/message`). The bubble names the view, so the message reads as a
   * follow-up from it rather than something the user typed.
   */
  mcpAppSource?: MessageMcpAppSource;
  /**
   * Orchestration role of the message author within a group conversation.
   * `'supervisor'` = the group's coordinating agent, `'member'` = a delegated
   * member agent. Persisted as a snapshot at write time (not derived at render)
   * so historical transcripts stay stable across later membership/role changes,
   * and so the standard message `role` stays `'assistant'` (training-friendly).
   * Supersedes the boolean {@link isSupervisor}, which is kept for back-compat.
   */
  /**
   * Creation provenance: id of the agent operation that produced this message
   * (`agent_operations.id`), stamped when the runtime creates the assistant
   * row. Always the message's OWN operation — for sub-agent (callAgent) turns
   * this is the sub-operation, not the root; climb `parent_operation_id` for
   * the root. Do not confuse with `work.rootOperationId` (Work display anchor,
   * root op, only on Work-producing rounds) or `verifyOperationId` (the run a
   * verify card verifies).
   */
  operationId?: string;
  orchestrationRole?: 'supervisor' | 'member';
  /** @deprecated use the top-level message `usage` field instead */
  outputAudioTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  outputImageTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  outputReasoningTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  outputTextTokens?: number;
  /**
   * Page selections attached to user message
   * Used for Ask AI functionality to persist selection context
   */
  pageSelections?: PageSelection[];
  performance?: ModelPerformance;
  /**
   * Flag indicating if message is pinned (excluded from compression)
   */
  pinned?: boolean;
  /**
   * Prompt-cache lifetime of the request that produced this assistant message,
   * written by the agent runtime. The chat input reads the latest one to tell
   * the user when an idle conversation's next reply re-reads the whole history;
   * see {@link MessagePromptCache}.
   */
  promptCache?: MessagePromptCache;
  /**
   * Emoji reactions on this message
   */
  reactions?: EmojiReaction[];
  /** @deprecated use the top-level message `usage` field instead */
  rejectedPredictionTokens?: number;
  /**
   * Message scope - indicates the context in which this message was created
   * Used by conversation-flow to determine how to handle message grouping and display
   * See MessageMapScope for available values
   */
  scope?: string;
  /**
   * Skills the user selected for this user turn, injected with their bodies
   * on this and every later turn of the topic by the server runtime.
   */
  selectedSkillIds?: string[];
  /**
   * Tools the user selected (or triggered via @agent mention) for this user
   * turn, kept enabled on this and every later turn of the topic by the server
   * runtime so the prompt-cache prefix and tool availability stay stable.
   */
  selectedToolIds?: string[];
  /** When the user sent this message; see `SentAtMetadata`. */
  sentAt?: SentAtMetadata;
  /**
   * External-signal lineage for messages produced as reactive replies
   * to an out-of-band trigger (Monitor stdout push, webhook callback,
   * scheduled tick, …) rather than a fresh user turn. Phase-1 storage —
   * Phase 2 () promotes this to a dedicated `messages.signal`
   * jsonb column.
   *
   * Conversation-flow groups signal-tagged TOOLLESS assistants into a
   * SignalCallbacksNode under the source tool. Tool-using assistants
   * may still carry this tag (the adapter clears the pending signal AT
   * tool_use time, but the stream_start tag fired one event earlier);
   * collectors must ignore the tag when `tools.length > 0`.
   *
   * Shape mirrors `ExternalSignalContext` in
   * `packages/heterogeneous-agents/src/types.ts` — duplicated here so
   * `@lobechat/types` stays free of an adapter-package dependency.
   */
  signal?: MessageSignal;
  /** Device the user sent this message from; see `SourceDeviceMetadata`. */
  sourceDevice?: SourceDeviceMetadata;
  /**
   * User message sent from the input queue while the previous turn was still
   * running. Renders as a continuation of that turn instead of a new one.
   */
  steer?: boolean;
  /**
   * The running operation a server-side `steer` message joined. The message is
   * stored on the branch the user looked at, which need not be the run's, so the
   * run recognizes it by this.
   *
   * `null` when it joined none on the server: it started a turn of its own ("send
   * now"), or joined a run in the browser. Absent only on rows stored before the
   * field existed. Server-owned, see `omitServerOwnedMessageMetadata`.
   */
  steerOperationId?: string | null;
  /**
   * Sub Agent ID - behavior depends on scope
   * - scope: 'sub_agent': conversation-flow will transform message.agentId to this value for display
   * - scope: 'group' | 'group_agent': indicates the agent that generated this message in group mode
   * Used by callAgent tool (sub_agent) and group orchestration (group modes)
   */
  /**
   * Present on a user message that delivers a background sub-agent's answer
   * (`callSubAgent` / `callAgent` with `runInBackground`) back to its parent
   * conversation: the answer is the content, and this is its sender in place
   * of the human.
   */
  subAgentCallback?: MessageSubAgentCallback;
  subAgentId?: string;
  /**
   * Task-callback card pointer (for role='taskCallback' messages). Identifies
   * the task whose handoff result was delivered back into this conversation and
   * the run outcome; the card header + jump link read off it.
   */
  taskCallback?: MessageTaskCallback;
  taskTitle?: string;
  // message content is multimodal, display content in the streaming, won't save to db
  tempDisplayContent?: string;
  /**
   * Tool execution time for tool messages (ms)
   */
  toolExecutionTimeMs?: number;
  toolResultStop?: boolean;
  /** Terminal tool-result flags retained for step redelivery. */
  toolResultSuccess?: boolean;
  /** Durable registration intent; omitted from runtime conversation contexts. */
  toolWorkRegistration?: WorkRegistrationIntent;
  /** @deprecated use the top-level message `usage` field instead */
  totalInputTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  totalOutputTokens?: number;
  /** @deprecated use the top-level message `usage` field instead */
  totalTokens?: number;
  /** @deprecated use `metadata.performance` instead */
  tps?: number;
  /**
   * Request source used by runtime routing, billing, and logs.
   */
  trigger?: RequestTrigger;
  /** @deprecated use `metadata.performance` instead */
  ttft?: number;
  /**
   * @deprecated Token usage has been promoted to the dedicated top-level `usage`
   * column / `UIChatMessage.usage` field. Reads fall back here for legacy rows,
   * but new writers should target the top-level `usage` instead.
   */
  usage?: ModelUsage;
  /**
   * The model reported no usage, so the server estimated the token counts from
   * the request and the output text. Only set alongside `executionSite: 'client'`.
   */
  usageEstimated?: boolean;
  /**
   * Agent Run operation id this verify card belongs to (for role='verify' messages).
   * References `agent_operations.id`; the card reads the verify plan + results off it.
   */
  verifyOperationId?: string;
  /** Display round number for the verify card (1-based; repair rounds are separate). */
  verifyRound?: number;
  /**
   * Final assistant message marker for Work artifacts produced during one root
   * operation. Work ownership stays on `work_versions.root_operation_id`; this
   * metadata only tells refreshed chat history where to render the cards.
   */
  work?: MessageWorkMetadata;
}

export interface MessageWorkMetadata {
  rootOperationId: string;
  userMessageId?: string;
}

/** Who sent a background sub-agent's answer — see `MessageMetadata.subAgentCallback`. */
/** The MCP App view a user message came from — see `MessageMetadata.mcpAppSource`. */
export interface MessageMcpAppSource {
  /** The MCP server (plugin or connector identifier) whose view posted the message. */
  identifier: string;
}

export interface MessageSubAgentCallback {
  /**
   * The agent that answered: a `callAgent` target, or the parent agent itself
   * for an anonymous `callSubAgent` clone. Its avatar is the sender's.
   */
  agentId?: string;
  /** The sender's label: the call's description, or the target agent's name. */
  name: string;
  status: 'completed' | 'error';
  /** The sub-agent's isolation thread (its full trace, and its id to follow up). */
  threadId: string;
}

/**
 * Pointer carried on a `role='taskCallback'` message — the result-bridge card
 * that reports a finished task's handoff back to its creator conversation
 * The handoff summary itself lives in the message `content`; this
 * pointer drives the card header (identifier + outcome) and the jump link.
 */
export interface MessageTaskCallback {
  /** Task identifier (e.g. `T-42`) for the card header + jump link. */
  identifier: string;
  /** Terminal outcome of the task run that produced this callback. */
  reason: 'done' | 'error' | 'interrupted';
  /** The task id (jump target → task detail). */
  taskId: string;
  /** The completed task topic, for an optional "view run" link. */
  topicId?: string;
}

/**
 * Persisted form of an external-signal trigger context — stamped on
 * messages produced as reactive replies to out-of-band events.
 *
 * Phase 1 lives under `MessageMetadata.signal`; Phase 2 ()
 * promotes to a dedicated `messages.signal` column with the same
 * shape (plus `rootSourceId` / `scopeKey` for agent-signal alignment).
 */
/** How a background task ended, as recorded on its `task-completion` signal. */
export type MessageTaskStatus = 'completed' | 'failed' | 'stopped';

export interface MessageSignal {
  /** Nth push from the same source (1 = first repeat result). */
  sequence?: number;
  /** Source `tool_use.id` (CC) / function call id whose repeat fired this signal. */
  sourceToolCallId: string;
  /** Tool name for UI labelling, e.g. `Monitor`. */
  sourceToolName: string;
  /**
   * How the background task ended, from CC's `task_notification.status`
   * (`killed` normalized to `stopped`). Only on `task-completion`; absent on
   * messages persisted before it was recorded.
   */
  taskStatus?: MessageTaskStatus;
  /**
   * CC's one-line `task_notification.summary`, e.g. `Agent "Review" finished`
   * or `Background command "Run tests" failed with exit code 1`. Only on
   * `task-completion`.
   */
  taskSummary?: string;
  /**
   * Discriminator for the trigger source.
   *
   * - `tool-stdout`: reactive turn driven by a long-running tool's stdout push.
   * - `tool-callback`: (future) one-shot async callback variant.
   * - `task-completion`: post-task summary turn after the long-running tool
   *   ended; keeps the summary inside the same AssistantGroup as the
   *   preceding callbacks.
   */
  type: 'tool-stdout' | 'tool-callback' | 'task-completion';
}
