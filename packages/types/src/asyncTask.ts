import type { SpendOrigin } from './agentRuntime';

export enum AsyncTaskType {
  Chunking = 'chunk',
  /** Full account or workspace data export built in the background (`data_export`). */
  DataExport = 'data_export',
  Embedding = 'embedding',
  ImageGeneration = 'image_generation',
  /** One-way Linear issue → task sync run in the background (`linear_issue_sync`). */
  LinearIssueSync = 'linear_issue_sync',
  MusicGeneration = 'music_generation',
  UserMemoryExtractionHourly = 'user_memory_extraction:hourly',
  UserMemoryExtractionWithChatTopic = 'user_memory_extraction:chat_topic',
  VideoGeneration = 'video_generation',
}

export enum AsyncTaskStatus {
  Error = 'error',
  Pending = 'pending',
  Processing = 'processing',
  Success = 'success',
}

export enum AsyncTaskErrorType {
  EmbeddingError = 'EmbeddingError',

  /**
   * The plan's vector storage cannot hold this file's vectors; nothing was embedded.
   */
  EmbeddingQuotaExceeded = 'EmbeddingQuotaExceeded',

  /**
   * File exceeds the in-memory parser limit and cannot be chunked.
   */
  FileTooLargeToParse = 'FileTooLargeToParse',

  /* ↓ cloud slot | free plan limit error type ↓ */
  /**
   * Free plan users are not allowed to use this feature
   */
  FreePlanLimit = 'FreePlanLimit',

  InvalidProviderAPIKey = 'InvalidProviderAPIKey',
  /**
   * Model is not included in the current personal or workspace plan
   */
  ModelAccessRestricted = 'ModelAccessRestricted',
  /**
   * Model not found on server
   */
  ModelNotFound = 'ModelNotFound',
  /* ↑ cloud slot ↑ */

  /**
   * the chunk parse result it empty
   */
  NoChunkError = 'NoChunkError',
  ProviderContentModeration = 'ProviderContentModeration',
  ServerError = 'ServerError',
  /**
   * Subscription plan limit reached (paid users run out of credits)
   */
  SubscriptionPlanLimit = 'SubscriptionPlanLimit',
  /**
   * this happens when a task is intentionally cancelled
   */
  TaskCancelled = 'TaskCancelled',
  /**
   * this happens when the task is not trigger successfully
   */
  TaskTriggerError = 'TaskTriggerError',
  Timeout = 'TaskTimeout',
  /* ↓ cloud slot | workspace freeze ↓ */
  /**
   * Workspace was manually frozen by an admin; spend is blocked until unfrozen.
   */
  WorkspaceFrozenByAdmin = 'WorkspaceFrozenByAdmin',
  /**
   * Workspace was auto-frozen by risk control after abnormal spend; spend is blocked
   * until manually unfrozen by an admin.
   */
  WorkspaceFrozenByRiskControl = 'WorkspaceFrozenByRiskControl',
  /**
   * Model tier exceeds the workspace member policy ceiling
   */
  WorkspaceModelRestricted = 'WorkspaceModelRestricted',
  /* ↑ cloud slot ↑ */
}

export interface AsyncTaskStructuredErrorItem {
  /**
   * Structured error cause when the top-level error wraps a lower-level failure.
   */
  cause?: AsyncTaskStructuredErrorItem;
  /**
   * Machine-readable error code from lower-level libraries or database drivers.
   */
  code?: string;
  layer?: string;
  memoryIndex?: number;
  message: string;
  /**
   * Error class name, for example `DrizzleQueryError` or `PostgresError`.
   */
  name?: string;
  preview?: string;
  sourceId?: string;
  sourceType?: string;
  stack?: string;
  stage?: string;
}

export interface AsyncTaskErrorBody {
  detail: string;
  extractErrors?: AsyncTaskStructuredErrorItem[];
  /**
   * Display name of the model family a cooldown pauses, set when the pause covers only that
   * family, so the message can point the user at other models.
   */
  pausedModelGroup?: string;
  persistErrors?: AsyncTaskStructuredErrorItem[];
  progressErrors?: AsyncTaskStructuredErrorItem[];
  retrievalErrors?: AsyncTaskStructuredErrorItem[];
  /** Earliest retry time for this failure, as an ISO timestamp. */
  retryAt?: string;
}

export interface IAsyncTaskError {
  body: string | AsyncTaskErrorBody;
  name: string;
}

export class AsyncTaskError implements IAsyncTaskError {
  constructor(name: string, message: string) {
    this.name = name;
    this.body = { detail: message };
  }

  name: string;

  body: AsyncTaskErrorBody;
}

export interface FileParsingTask {
  chunkCount?: number | null;
  chunkingError?: IAsyncTaskError | null;
  chunkingStatus?: AsyncTaskStatus | null;
  embeddingError?: IAsyncTaskError | null;
  embeddingStatus?: AsyncTaskStatus | null;
  finishEmbedding?: boolean;
}

export interface UserMemoryExtractionProgress {
  completedTopics: number;
  totalTopics: number | null;
}

/**
 * Provider metadata for Upstash workflow-backed async task runs.
 */
export interface UpstashWorkflowRunMetadata {
  /**
   * Workflow run id of the wrapper run that created this async task.
   */
  entryWorkflowRunId?: string;
  /**
   * Known workflow run ids associated with this task.
   */
  workflowRunIds?: string[];
}

/**
 * Shared cancellation metadata for memory extraction async tasks.
 */
export interface MemoryExtractionControlMetadata {
  /**
   * Who initiated cancellation.
   */
  cancelledBy?: 'system' | 'user' | 'webhook';
  /**
   * Human-readable reason for cancellation when available.
   */
  cancelReason?: string;
  /**
   * ISO timestamp indicating when cancellation was requested.
   */
  cancelRequestedAt?: string;
  /**
   * Provider-specific cancellation metadata.
   */
  upstash?: UpstashWorkflowRunMetadata;
}

export interface UserMemoryExtractionMetadata {
  control?: MemoryExtractionControlMetadata;
  progress: UserMemoryExtractionProgress;
  range?: {
    from?: string;
    to?: string;
  };
  source: 'chat_topic';
}

/**
 * Progress counters for hourly user memory extraction scheduler runs.
 */
export interface HourlyUserMemoryExtractionProgress {
  processedUsers: number;
  scheduledBatches: number;
  scheduledChildRuns: number;
}

/**
 * Metadata persisted for hourly user memory extraction async tasks.
 */
export interface HourlyUserMemoryExtractionMetadata {
  control?: MemoryExtractionControlMetadata;
  cursor?: {
    createdAt: string;
    id: string;
  };
  progress: HourlyUserMemoryExtractionProgress;
  source: 'hourly_chat_topic';
  startedAt: string;
}

export type VideoGenerationCompletionMode = 'polling' | 'webhook';

export interface VideoGenerationTaskMetadata {
  completionClaimedAt?: string;
  completionEventId?: string;
  completionMode?: VideoGenerationCompletionMode;
  precharge?: unknown;
  previousGenerationId?: string;
  route?: VideoGenerationRoute;
  /**
   * Origin of the submitting request, carried across the async boundary so the
   * completion charge (webhook / polling) can keep the spend attributed.
   *
   * Persisted on the async task row under this exact key. It was named
   * `spendAttribution` before Agent Share v2; no double-read is needed because
   * the feature had not shipped, so no stored row carries the old key.
   */
  spendOrigin?: SpendOrigin;
  webhookToken?: string;
}

/** Metadata stored on each `music_generation` async task of one batch. */
export interface MusicGenerationTaskMetadata {
  /** Position of this generation in the batch; the provider's n-th track lands here. */
  index?: number;
  precharge?: unknown;
  /** Channel that accepted an asynchronous task, so polling reaches the same channel. */
  route?: {
    channelId?: string;
    channelIndex?: number;
    model?: string;
    routerId?: string;
  };
  /** Origin of the submitting request, kept for the completion charge. */
  spendOrigin?: SpendOrigin;
  /** One-time token the provider callback URL carries. */
  webhookToken?: string;
}

export interface VideoGenerationRoute {
  apiType: string;
  /**
   * Router attempt that created the video, so the completion charge can be attributed to it.
   * Routing ignores it: only `routerId` and `channelId` pin later polls.
   */
  attemptId?: string;
  channelId?: string;
  routerId?: string;
}
