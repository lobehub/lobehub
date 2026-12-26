import type { GroundingSearch } from '../../search';
import type {
  ChatMessageError,
  ChatToolPayload,
  MessageMetadata,
  ModelReasoning,
  ModelUsage,
  ToolIntervention,
} from '../common';

export interface DBMessageItem {
  agentId: string | null;

  clientId: string | null;
  content: string;
  createdAt: Date;
  error: any | null;
  favorite: boolean | null;

  id: string;
  metadata?: MessageMetadata | null;
  model: string | null;
  observationId: string | null;

  parentId: string | null;
  provider: string | null;
  quotaId: string | null;
  reasoning: ModelReasoning | null;
  role: string;
  search: GroundingSearch | null;
  sessionId: string | null;

  threadId: string | null;
  tools: any | null;

  topicId: string | null;

  traceId: string | null;
  updatedAt: Date;
  /**
   * Token usage + cost, promoted out of `metadata.usage` into a dedicated
   * column. Reads prefer this, falling back to `metadata.usage` for legacy rows.
   */
  usage?: ModelUsage | null;
  userId: string;
  workspaceId: string | null;
}

export interface MessagePluginItem {
  apiName?: string;
  arguments?: string;
  clientId?: string;
  error?: any;
  id: string;
  identifier?: string;
  intervention?: ToolIntervention;
  state?: any;
  toolCallId?: string;
  type: string;
  userId: string;
}

/** A single authorized row shared by transcript readers and portable exporters. */
export interface TopicTranscriptMessage {
  agentId: string | null;
  content: string | null;
  createdAt: Date;
  error: ChatMessageError | null;
  /** Visible attachment references. Never a storage location or signed URL. */
  files?: { fileType: string; id: string; name: string; size: number }[];
  id: string;
  messageGroupId: string | null;
  metadata: MessageMetadata | null;
  model: string | null;
  parentId: string | null;
  pluginError: unknown;
  provider: string | null;
  reasoning: ModelReasoning | null;
  role: string;
  threadId: string | null;
  toolCallId: string | null;
  tools: ChatToolPayload[] | null;
  usage: ModelUsage | null;
}
