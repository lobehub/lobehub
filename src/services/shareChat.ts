import type {
  AgentHarness,
  ExecAgentClientIds,
  ExecAgentResult,
  FollowUpBehavior,
  ModelWait,
  UIChatMessage,
  UserInterventionConfig,
} from '@lobechat/types';

import { shareChatService as deploymentShareChatService } from '@/business/client/services/shareChat';
import type { TopicModel } from '@/database/models/topic';
import type {
  ResolveAgentInterventionBySourceParams,
  ResolveAgentInterventionBySourceResult,
  ResumeApprovalParam,
  ResumeToolResultParam,
} from '@/services/aiAgent';

export interface ShareChatExecParams {
  clientCapabilities?: AgentHarness[];
  /** Client-minted ids for the rows this run creates (fresh sends only). */
  clientIds?: ExecAgentClientIds;
  commandId?: string;
  /**
   * Files the visitor uploaded through {@link ShareChatService.createFile} to
   * attach to this turn. The server re-checks each id's share provenance, so
   * ids of anyone else's files are rejected rather than leaked.
   */
  fileIds?: string[];
  /** Resumes only: the pending tool message (or assistant) the resume continues from. */
  parentMessageId?: string;
  prompt: string;
  /** Resume a run parked on a single tool approval (legacy, non-durable path). */
  resumeApproval?: ResumeApprovalParam;
  /** Batch form of `resumeApproval`. */
  resumeApprovals?: ResumeApprovalParam[];
  /** Resume a run parked on a client tool call with its result (e.g. askUserQuestion). */
  resumeToolResult?: ResumeToolResultParam;
  shareId: string;
  /** The prompt was queued behind a running turn and renders as its continuation. */
  steer?: boolean;
  /** Absent → the server creates a new visitor topic (counted against the topic cap). */
  topicId?: string | null;
  /**
   * The visitor's own approval mode. Tools granted by the share run their
   * normal `humanIntervention` policy, with the visitor as the approver.
   */
  userInterventionConfig?: UserInterventionConfig;
}

/**
 * Visitor-facing chat APIs for shared agents. Mirrors the slice of
 * `aiAgentService` the gateway transport needs (exec + token refresh) plus the
 * visitor-scoped topic/message reads — all keyed by shareId, authorized
 * server-side against `topics.senderId`.
 */
export interface ShareUploadMetadata {
  codec?: string;
  durationMs?: number;
  height?: number;
  mimeType?: string;
  ratio?: number;
  width?: number;
}

export interface ShareCreateFileParams {
  fileType: string;
  metadata?: ShareUploadMetadata;
  name: string;
  pathname: string;
  shareId: string;
  size: number;
}

export interface ShareChatHeteroResolution {
  cancelled?: boolean;
  cancelReason?: 'user_cancelled';
  operationId: string;
  resolutionRequestId: string;
  result?: Record<string, unknown>;
  toolCallId: string;
}

/** A visitor's own topic with the share, as the share chat API lists it. */
export type ShareVisitorTopicItem = Awaited<ReturnType<TopicModel['queryBySender']>>[number];

/**
 * The visitor-facing chat API of a shared Agent, keyed by shareId and authorized server-side
 * against the visitor's own topics. The surface is a business slot
 * (`@/business/client/services/shareChat`): this build has no Agent sharing, so its default
 * rejects every call, and a deployment with sharing provides the real one.
 */
export interface ShareChatServiceApi {
  /** Release an abandoned share upload reservation; best-effort, never throws. */
  abortUpload: (shareId: string, pathname: string) => Promise<void>;
  createFile: (params: ShareCreateFileParams) => Promise<{ id: string; url: string }>;
  createUploadUrl: (
    shareId: string,
    file: { name: string; size: number },
  ) => Promise<{ pathname: string; url: string }>;
  execAgentTask: (
    params: ShareChatExecParams,
    options?: { signal?: AbortSignal },
  ) => Promise<ExecAgentResult & { gatewayUrl?: string; scope?: string }>;
  getDocument: (
    shareId: string,
    topicId: string,
    documentId: string,
  ) => Promise<{ content?: string | null }>;
  getMessages: (shareId: string, topicId: string) => Promise<UIChatMessage[]>;
  getTopics: (shareId: string) => Promise<ShareVisitorTopicItem[]>;
  interruptTask: (shareId: string, topicId: string, operationId: string) => Promise<unknown>;
  issueGatewayUserToken: (
    shareId: string,
    operationId?: string,
  ) => Promise<{ token: string; gatewayUrl?: string }>;
  refreshGatewayToken: (
    shareId: string,
    topicId: string,
  ) => Promise<{
    engine?: AgentHarness;
    gatewayUrl?: string;
    /** `null` when nothing keeps it waiting, absent when that is not known. */
    modelWait?: ModelWait | null;
    operationId?: string;
    scope?: string;
    token: string;
  }>;
  removeFile: (shareId: string, fileId: string) => Promise<void>;
  resolveInterventionBySource: (
    shareId: string,
    topicId: string,
    params: ResolveAgentInterventionBySourceParams,
  ) => Promise<ResolveAgentInterventionBySourceResult>;
  setQueuedMessages: (
    shareId: string,
    topicId: string,
    operationId: string,
    pending: boolean,
    options?: { followUpMode?: FollowUpBehavior },
  ) => Promise<unknown>;
  stopPendingApproval: (
    shareId: string,
    params: { batchId: string; operationId: string; toolMessageIds: string[]; topicId: string },
  ) => Promise<unknown>;
  submitHeteroIntervention: (
    shareId: string,
    topicId: string,
    resolution: ShareChatHeteroResolution,
  ) => Promise<unknown>;
}

// Keep the public interface independent of the deployment's concrete class.
// Older issuers omit gatewayUrl. The Go mux rejects such a ticket before dialing.
export const shareChatService: ShareChatServiceApi = deploymentShareChatService;
