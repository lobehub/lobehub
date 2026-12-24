import type { ILobeAgentRuntimeErrorType } from '@lobechat/types';
import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';

import type { ErrorAttribution, ErrorCategory, ErrorSeverity } from './taxonomy';

/**
 * Cloud-only business codes live in `ChatErrorType` (not `AgentRuntimeErrorType`)
 * because they're emitted solely by LobeHub Cloud. They're still classified
 * here, marked `cloudOnly`, and shown with a `C` prefix (e.g. `C2002`).
 */
export type CloudErrorCode =
  | typeof ChatErrorType.AgentConcurrencyLimitExceeded
  | typeof ChatErrorType.AgentShareProviderNotSupported
  | typeof ChatErrorType.ChannelAttachmentUnavailable
  | typeof ChatErrorType.FreePlanLimit
  | typeof ChatErrorType.InsufficientBudgetForAgentRunFee
  | typeof ChatErrorType.InsufficientBudgetForModel
  | typeof ChatErrorType.LobeHubModelDeprecated
  | typeof ChatErrorType.ManagedDeviceEnded
  | typeof ChatErrorType.ManagedDeviceFrozen
  | typeof ChatErrorType.ShareAttachmentTooLarge
  | typeof ChatErrorType.ShareFileStorageExceeded
  | typeof ChatErrorType.ShareFundingExhausted
  | typeof ChatErrorType.ShareHeteroDeviceUnavailable
  | typeof ChatErrorType.ShareHeterogeneousAgentUnsupported
  | typeof ChatErrorType.ShareMessageLimitExceeded
  | typeof ChatErrorType.SharePromptTooLong
  | typeof ChatErrorType.ShareSpendLimitExceeded
  | typeof ChatErrorType.SubscriptionPlanLimit
  | typeof ChatErrorType.WorkspaceFrozenByAdmin
  | typeof ChatErrorType.WorkspaceFrozenByRiskControl
  | typeof ChatErrorType.WorkspaceModelRestricted
  | typeof ChatErrorType.WorkspaceSubscriptionInactive;

/** Every code the spec table can classify. */
export type SpecErrorCode = CloudErrorCode | ILobeAgentRuntimeErrorType;

export interface ErrorCodeSpec {
  attribution: ErrorAttribution;
  category: ErrorCategory;
  /** Only LobeHub Cloud emits this code; its reference starts with `C`. */
  cloudOnly?: true;
  code: SpecErrorCode;
  /** Whether this error counts toward operational failure metrics. */
  countAsFailure: boolean;

  /** Short English description for dashboards / docs. */
  description: string;
  /** HTTP status code returned to the client. */
  httpStatus: number;

  /**
   * Marks a catch-all / under-classified bucket (ProviderBizError,
   * UpstreamHttpError, AgentRuntimeError, DatabasePersistError, …). Orthogonal
   * to `category`: monitoring tracks total fallback volume to decide where
   * finer codes are still worth carving out. Omitted (falsy) for terminal codes.
   */
  isFallback?: boolean;

  /**
   * Stable numeric identifier surfaced as `E<numericId>` (e.g. `E1001`), or as
   * `C<numericId>` for Cloud-only codes (e.g. `C2002`). The two series reuse the
   * same digits for different errors, so digits alone do not name one.
   *
   * Append-only: once assigned, a (code, numericId) pair must never change so
   * that external docs / support tickets / SDKs can reference it long-term.
   * Structure: digit 1 = category (`CATEGORY_NUMERIC_PREFIX`); the rest is the
   * sequence within that category and series.
   */
  numericId: number;

  /** Whether transport-level retry is allowed. */
  retryable: boolean;

  /** Whether RouterRuntime may continue with a different route option. */
  routeFallback?: boolean;

  severity: ErrorSeverity;
}

type SpecMap = Partial<Record<SpecErrorCode, ErrorCodeSpec>>;

/**
 * Single source of truth for every runtime error code.
 *
 * To add a new code:
 *   1. Add it to `AgentRuntimeErrorType` in `@lobechat/types/agentRuntime.ts`
 *      (or `ChatErrorType` + `CloudErrorCode` above for Cloud-only codes).
 *   2. Add a spec entry here (Cloud-only codes set `cloudOnly`).
 *   3. Add a locale key `response.<code>` in `src/locales/default/error.ts`.
 *   4. (If user-side) add upstream message patterns in `./patterns.ts`.
 */
export const ERROR_CODE_SPECS: SpecMap = {
  // ─── 1xxx Auth / Credentials ──────────────────────────────────────────
  [AgentRuntimeErrorType.InvalidProviderAPIKey]: {
    code: AgentRuntimeErrorType.InvalidProviderAPIKey,
    numericId: 1001,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 401,
    retryable: false,
    countAsFailure: false,
    description: 'API key is invalid, revoked, or rejected by the upstream auth.',
  },
  [AgentRuntimeErrorType.InvalidGithubToken]: {
    code: AgentRuntimeErrorType.InvalidGithubToken,
    numericId: 1002,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 401,
    retryable: false,
    countAsFailure: false,
    description: 'GitHub Personal Access Token is invalid or revoked.',
  },
  [AgentRuntimeErrorType.InvalidGithubCopilotToken]: {
    code: AgentRuntimeErrorType.InvalidGithubCopilotToken,
    numericId: 1003,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 401,
    retryable: false,
    countAsFailure: false,
    description: 'No active GitHub Copilot subscription or access denied.',
  },
  [AgentRuntimeErrorType.InvalidBedrockCredentials]: {
    code: AgentRuntimeErrorType.InvalidBedrockCredentials,
    numericId: 1004,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 401,
    retryable: false,
    countAsFailure: false,
    description: 'AWS Bedrock credentials are invalid or signature mismatch.',
  },
  [AgentRuntimeErrorType.InvalidVertexCredentials]: {
    code: AgentRuntimeErrorType.InvalidVertexCredentials,
    numericId: 1005,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 401,
    retryable: false,
    countAsFailure: false,
    description: 'Google Vertex credentials are invalid or service-account misconfigured.',
  },
  [AgentRuntimeErrorType.PermissionDenied]: {
    code: AgentRuntimeErrorType.PermissionDenied,
    numericId: 1006,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Provider denied access (project blocked, model gated, etc.).',
  },

  [AgentRuntimeErrorType.AccountDeactivated]: {
    code: AgentRuntimeErrorType.AccountDeactivated,
    numericId: 1007,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Provider account is suspended or deactivated.',
  },
  [AgentRuntimeErrorType.LocationNotSupportError]: {
    code: AgentRuntimeErrorType.LocationNotSupportError,
    numericId: 1008,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Provider unavailable from the caller geographic region.',
  },
  // —— Cloud-only ——
  [ChatErrorType.WorkspaceModelRestricted]: {
    code: ChatErrorType.WorkspaceModelRestricted,
    numericId: 1001,
    cloudOnly: true,
    category: 'auth',
    severity: 'info',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'A workspace admin restricted the requested LobeHub Cloud model for this member.',
  },
  [ChatErrorType.WorkspaceFrozenByAdmin]: {
    code: ChatErrorType.WorkspaceFrozenByAdmin,
    numericId: 1002,
    cloudOnly: true,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Workspace was frozen by a LobeHub admin.',
  },
  [ChatErrorType.WorkspaceFrozenByRiskControl]: {
    code: ChatErrorType.WorkspaceFrozenByRiskControl,
    numericId: 1003,
    cloudOnly: true,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Workspace was frozen automatically by risk control.',
  },

  // ─── 2xxx Quota / Billing ─────────────────────────────────────────────
  [AgentRuntimeErrorType.InsufficientQuota]: {
    code: AgentRuntimeErrorType.InsufficientQuota,
    numericId: 2001,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 429,
    retryable: false,
    countAsFailure: false,
    description: 'Account balance or billing quota exhausted.',
  },
  // —— Cloud-only ——
  [ChatErrorType.FreePlanLimit]: {
    code: ChatErrorType.FreePlanLimit,
    numericId: 2001,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description: 'LobeHub Cloud free-plan usage limit reached.',
  },
  [ChatErrorType.InsufficientBudgetForModel]: {
    code: ChatErrorType.InsufficientBudgetForModel,
    numericId: 2002,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description: 'LobeHub Cloud balance is positive but below the model’s estimated cost.',
  },
  [ChatErrorType.SubscriptionPlanLimit]: {
    code: ChatErrorType.SubscriptionPlanLimit,
    numericId: 2003,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description:
      'LobeHub Cloud paid-plan allowance reached, or the plan tier does not cover the requested model.',
  },
  [ChatErrorType.InsufficientBudgetForAgentRunFee]: {
    code: ChatErrorType.InsufficientBudgetForAgentRunFee,
    numericId: 2004,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description:
      'Balance cannot pay the per-run agent fee; refused before the run starts, also on the user’s own key.',
  },
  [ChatErrorType.WorkspaceSubscriptionInactive]: {
    code: ChatErrorType.WorkspaceSubscriptionInactive,
    numericId: 2005,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description:
      'Workspace’s paid subscription has lapsed; spending is blocked until it is renewed.',
  },
  [ChatErrorType.ShareSpendLimitExceeded]: {
    code: ChatErrorType.ShareSpendLimitExceeded,
    numericId: 2006,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Shared agent reached its monthly spend limit; recovers on the next reset.',
  },
  [ChatErrorType.ShareFundingExhausted]: {
    code: ChatErrorType.ShareFundingExhausted,
    numericId: 2007,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Shared agent’s visitor tips are spent and its owner’s monthly limit is reached.',
  },
  [ChatErrorType.ShareMessageLimitExceeded]: {
    code: ChatErrorType.ShareMessageLimitExceeded,
    numericId: 2008,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 429,
    retryable: false,
    countAsFailure: false,
    description: 'Visitor sent every message this shared agent allows them.',
  },
  [ChatErrorType.ShareFileStorageExceeded]: {
    code: ChatErrorType.ShareFileStorageExceeded,
    numericId: 2009,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description:
      'Visitor attachments would exceed the shared agent’s file storage or its creator’s own.',
  },
  [ChatErrorType.ManagedDeviceEnded]: {
    code: ChatErrorType.ManagedDeviceEnded,
    numericId: 2010,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 410,
    retryable: false,
    countAsFailure: false,
    description: 'Managed cloud device was deleted because its service period ended.',
  },
  [ChatErrorType.ManagedDeviceFrozen]: {
    code: ChatErrorType.ManagedDeviceFrozen,
    numericId: 2011,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description: 'Managed cloud device is paused until its service is renewed.',
  },

  // ─── 3xxx Capacity ────────────────────────────────────────────────────
  [AgentRuntimeErrorType.RateLimitExceeded]: {
    code: AgentRuntimeErrorType.RateLimitExceeded,
    numericId: 3001,
    category: 'capacity',
    severity: 'warning',
    attribution: 'provider',
    httpStatus: 429,
    retryable: true,
    countAsFailure: false,
    description: 'Short-window rate limit (RPM / TPM / concurrency) reached.',
  },
  [AgentRuntimeErrorType.ProviderServiceUnavailable]: {
    code: AgentRuntimeErrorType.ProviderServiceUnavailable,
    numericId: 3002,
    category: 'capacity',
    severity: 'warning',
    attribution: 'provider',
    httpStatus: 503,
    retryable: true,
    countAsFailure: false,
    description: 'Upstream returned 503 / overloaded / temporarily unavailable.',
  },
  [AgentRuntimeErrorType.NoAvailableChannel]: {
    code: AgentRuntimeErrorType.NoAvailableChannel,
    numericId: 3003,
    category: 'capacity',
    severity: 'warning',
    attribution: 'provider',
    httpStatus: 503,
    retryable: false,
    countAsFailure: false,
    description: 'Proxy / router has no available channel or key for the model.',
  },
  [AgentRuntimeErrorType.OllamaServiceUnavailable]: {
    code: AgentRuntimeErrorType.OllamaServiceUnavailable,
    numericId: 3004,
    category: 'capacity',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 472,
    retryable: false,
    countAsFailure: false,
    description: 'Local Ollama service is not reachable.',
  },
  [AgentRuntimeErrorType.ComfyUIServiceUnavailable]: {
    code: AgentRuntimeErrorType.ComfyUIServiceUnavailable,
    numericId: 3005,
    category: 'capacity',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 472,
    retryable: false,
    countAsFailure: false,
    description: 'Local ComfyUI service is not reachable.',
  },
  // —— Cloud-only ——
  [ChatErrorType.AgentConcurrencyLimitExceeded]: {
    code: ChatErrorType.AgentConcurrencyLimitExceeded,
    numericId: 3001,
    cloudOnly: true,
    category: 'capacity',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 429,
    retryable: true,
    countAsFailure: false,
    description:
      'User already has as many agent runs in flight as allowed; recovers when one finishes.',
  },

  // ─── 4xxx Request / Model ─────────────────────────────────────────────
  [AgentRuntimeErrorType.ModelNotFound]: {
    code: AgentRuntimeErrorType.ModelNotFound,
    numericId: 4001,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 404,
    retryable: false,
    countAsFailure: false,
    description: 'Requested model does not exist or the token has no access to it.',
  },
  [AgentRuntimeErrorType.ExceededContextWindow]: {
    code: AgentRuntimeErrorType.ExceededContextWindow,
    numericId: 4002,
    category: 'request',
    severity: 'info',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    routeFallback: false,
    countAsFailure: false,
    description: 'Prompt + tool payload exceeds the model context window.',
  },
  [AgentRuntimeErrorType.ExceededToolLimit]: {
    code: AgentRuntimeErrorType.ExceededToolLimit,
    numericId: 4003,
    category: 'request',
    severity: 'info',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'Tools array exceeds the configured count or payload limit.',
  },
  [AgentRuntimeErrorType.CapabilityNotSupported]: {
    code: AgentRuntimeErrorType.CapabilityNotSupported,
    numericId: 4004,
    category: 'request',
    severity: 'info',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'Model does not support the requested capability (VLM / tool / prefill).',
  },
  [AgentRuntimeErrorType.InvalidRequestFormat]: {
    code: AgentRuntimeErrorType.InvalidRequestFormat,
    numericId: 4005,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    routeFallback: false,
    countAsFailure: false,
    description: 'Upstream rejected the request as malformed (bad JSON / schema / parameters).',
  },
  [AgentRuntimeErrorType.RequestBodyTooLarge]: {
    code: AgentRuntimeErrorType.RequestBodyTooLarge,
    numericId: 4006,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    routeFallback: false,
    countAsFailure: false,
    description: 'Upstream rejected the serialized request body as too large.',
  },
  [AgentRuntimeErrorType.ExceededImageLimit]: {
    code: AgentRuntimeErrorType.ExceededImageLimit,
    numericId: 4007,
    category: 'request',
    severity: 'info',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    routeFallback: true,
    countAsFailure: false,
    description: 'Upstream rejected the request for exceeding its per-request image count limit.',
  },
  [AgentRuntimeErrorType.InputFileTooLarge]: {
    code: AgentRuntimeErrorType.InputFileTooLarge,
    numericId: 4008,
    category: 'request',
    severity: 'info',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    routeFallback: false,
    countAsFailure: false,
    description: 'A user-attached file exceeds the size limit for inlining into the model request.',
  },
  // —— Cloud-only ——
  [ChatErrorType.LobeHubModelDeprecated]: {
    code: ChatErrorType.LobeHubModelDeprecated,
    numericId: 4001,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 404,
    retryable: false,
    countAsFailure: false,
    description: 'Requested LobeHub Cloud model has been deprecated / removed.',
  },
  [ChatErrorType.SharePromptTooLong]: {
    code: ChatErrorType.SharePromptTooLong,
    numericId: 4002,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'Visitor’s message to a shared agent is too long.',
  },
  [ChatErrorType.ShareAttachmentTooLarge]: {
    code: ChatErrorType.ShareAttachmentTooLarge,
    numericId: 4003,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 413,
    retryable: false,
    countAsFailure: false,
    description: 'Visitor’s turn carries too many files, or one that is too large.',
  },
  [ChatErrorType.ShareHeterogeneousAgentUnsupported]: {
    code: ChatErrorType.ShareHeterogeneousAgentUnsupported,
    numericId: 4004,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Agent’s configuration cannot run for shared visitors.',
  },
  [ChatErrorType.AgentShareProviderNotSupported]: {
    code: ChatErrorType.AgentShareProviderNotSupported,
    numericId: 4005,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Shared agent uses a provider that is not supported for visitors.',
  },
  [ChatErrorType.ChannelAttachmentUnavailable]: {
    code: ChatErrorType.ChannelAttachmentUnavailable,
    numericId: 4006,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'Channel message names a file its sender cannot attach there.',
  },

  // ─── 5xxx Safety ──────────────────────────────────────────────────────
  [AgentRuntimeErrorType.ContentModeration]: {
    code: AgentRuntimeErrorType.ContentModeration,
    numericId: 5001,
    category: 'safety',
    severity: 'info',
    attribution: 'user',
    httpStatus: 451,
    retryable: false,
    countAsFailure: false,
    description: 'Upstream content-safety filter rejected the input or output.',
  },

  // ─── 6xxx Network ─────────────────────────────────────────────────────
  [AgentRuntimeErrorType.ProviderNetworkError]: {
    code: AgentRuntimeErrorType.ProviderNetworkError,
    numericId: 6001,
    category: 'network',
    severity: 'warning',
    attribution: 'system',
    httpStatus: 500,
    retryable: true,
    countAsFailure: false,
    description: 'Connection timeout / network drop talking to the provider.',
  },
  [AgentRuntimeErrorType.RemoteMediaDownloadTimeout]: {
    code: AgentRuntimeErrorType.RemoteMediaDownloadTimeout,
    numericId: 6002,
    category: 'network',
    severity: 'warning',
    attribution: 'system',
    httpStatus: 500,
    retryable: false,
    routeFallback: true,
    countAsFailure: false,
    description: 'Provider timed out while downloading a remote image or file URL.',
  },
  [AgentRuntimeErrorType.ClientLlmExecutorLost]: {
    code: AgentRuntimeErrorType.ClientLlmExecutorLost,
    numericId: 6003,
    category: 'network',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 500,
    retryable: true,
    countAsFailure: false,
    description:
      'The user device running a relayed model request went silent (closed, refreshed or disconnected) mid-stream.',
  },
  [AgentRuntimeErrorType.ClientLlmTimeout]: {
    code: AgentRuntimeErrorType.ClientLlmTimeout,
    numericId: 6004,
    category: 'network',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 500,
    retryable: true,
    countAsFailure: false,
    description:
      'A relayed model request on the user device missed its first-output or total deadline.',
  },
  [AgentRuntimeErrorType.ProviderStreamInterrupted]: {
    code: AgentRuntimeErrorType.ProviderStreamInterrupted,
    numericId: 6005,
    category: 'network',
    severity: 'warning',
    // The provider ended the response without a terminal event. Nothing on our
    // side failed to parse, so this is not a harness stream error.
    attribution: 'provider',
    httpStatus: 500,
    retryable: true,
    routeFallback: true,
    countAsFailure: false,
    description:
      'Provider closed the stream before sending a terminal event (stop / usage / error).',
  },
  // —— Cloud-only ——
  [ChatErrorType.ShareHeteroDeviceUnavailable]: {
    code: ChatErrorType.ShareHeteroDeviceUnavailable,
    numericId: 6001,
    cloudOnly: true,
    category: 'network',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 409,
    retryable: false,
    countAsFailure: false,
    description: 'Device that runs the shared local CLI agent is offline or not set.',
  },

  // ─── 7xxx Stream / Runtime ────────────────────────────────────────────
  [AgentRuntimeErrorType.StreamChunkError]: {
    code: AgentRuntimeErrorType.StreamChunkError,
    numericId: 7001,
    category: 'stream',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 500,
    retryable: false,
    countAsFailure: true,
    description: 'Failed to parse or process a streaming chunk from the provider.',
  },
  [AgentRuntimeErrorType.OperationInactivityTimeout]: {
    code: AgentRuntimeErrorType.OperationInactivityTimeout,
    numericId: 7002,
    category: 'stream',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 500,
    retryable: false,
    countAsFailure: true,
    description:
      'The platform abandoned an agent operation that stopped making progress: the gateway inactivity watchdog, a stale lease the reaper reclaimed, or a running row whose state was lost (`AbandonOperationService`).',
  },
  [AgentRuntimeErrorType.ConversationParentMissing]: {
    code: AgentRuntimeErrorType.ConversationParentMissing,
    numericId: 7003,
    // Usually the user deleted the topic / parent message mid-operation, so
    // attribution is `user` and it does not count as an operational failure.
    // (category stays `stream` — numericId 7003 is append-only — even though
    // attribution is user-side; the two dimensions are orthogonal.)
    category: 'stream',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 500,
    retryable: false,
    countAsFailure: false,
    description:
      'Conversation chain broken — the referenced parent message no longer exists, usually because the user deleted the topic mid-operation.',
  },
  [AgentRuntimeErrorType.DatabasePersistError]: {
    code: AgentRuntimeErrorType.DatabasePersistError,
    numericId: 7004,
    category: 'stream',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 500,
    retryable: false,
    countAsFailure: true,
    isFallback: true,
    description: 'Persistence-layer query / transaction failed (Drizzle "Failed query: …").',
  },
  [AgentRuntimeErrorType.StateStorePersistError]: {
    code: AgentRuntimeErrorType.StateStorePersistError,
    numericId: 7005,
    category: 'stream',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 500,
    retryable: false,
    countAsFailure: true,
    description: 'State-store (Redis / Upstash) connection dropped or command aborted mid-flight.',
  },
  [AgentRuntimeErrorType.ContextEnginePipelineError]: {
    code: AgentRuntimeErrorType.ContextEnginePipelineError,
    numericId: 7006,
    category: 'stream',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 500,
    retryable: false,
    countAsFailure: true,
    description:
      'Context-engine pipeline processor crashed ("Processor [<name>] execution failed").',
  },
  [AgentRuntimeErrorType.StateStoreReadError]: {
    code: AgentRuntimeErrorType.StateStoreReadError,
    numericId: 7007,
    category: 'stream',
    severity: 'error',
    attribution: 'system',
    httpStatus: 500,
    retryable: false,
    countAsFailure: true,
    description:
      'State-store (Redis / Upstash) read failed: a blocking read (XREAD / BLPOP) aborted because the caller disconnected ("ERR caller gone"), or the operation\'s agent state could not be loaded ("Agent state not found for operation …"). System-side — counts as a failure.',
  },

  [AgentRuntimeErrorType.HarnessJsonParseError]: {
    code: AgentRuntimeErrorType.HarnessJsonParseError,
    numericId: 7008,
    category: 'stream',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 500,
    // Deterministic: the same corrupt payload re-parses to the same failure, so
    // a transport retry only re-burns the run's tokens.
    retryable: false,
    countAsFailure: true,
    description:
      'A harness-side `JSON.parse` threw on data the harness produced or stored ("… in JSON at position N" / "Unexpected end of JSON input") — a serialization bug, not an upstream response.',
  },

  [AgentRuntimeErrorType.LlmStepTimeout]: {
    code: AgentRuntimeErrorType.LlmStepTimeout,
    numericId: 7009,
    category: 'stream',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 500,
    // The step already used the invocation's whole budget; a retry regenerates
    // the same long output from scratch and is billed again by the upstream.
    retryable: false,
    countAsFailure: true,
    description:
      'A server-side LLM call was stopped shortly before its step invocation hit the host function timeout (`maxDuration`), typically a very long reasoning or output stream.',
  },

  // ─── 8xxx Provider (catch-all) ────────────────────────────────────────
  [AgentRuntimeErrorType.AgentRuntimeError]: {
    code: AgentRuntimeErrorType.AgentRuntimeError,
    numericId: 8001,
    category: 'provider',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 470,
    retryable: false,
    countAsFailure: true,
    isFallback: true,
    description: 'Generic Agent Runtime module error.',
  },
  [AgentRuntimeErrorType.ProviderBizError]: {
    code: AgentRuntimeErrorType.ProviderBizError,
    numericId: 8002,
    category: 'provider',
    severity: 'error',
    attribution: 'provider',
    httpStatus: 471,
    retryable: false,
    countAsFailure: true,
    isFallback: true,
    description: 'Generic provider biz error (unclassified upstream failure).',
  },
  [AgentRuntimeErrorType.ProviderNoImageGenerated]: {
    code: AgentRuntimeErrorType.ProviderNoImageGenerated,
    numericId: 8003,
    category: 'provider',
    severity: 'warning',
    attribution: 'provider',
    httpStatus: 471,
    retryable: false,
    routeFallback: false,
    countAsFailure: true,
    description: 'Image-generation provider returned no image.',
  },
  [AgentRuntimeErrorType.OllamaBizError]: {
    code: AgentRuntimeErrorType.OllamaBizError,
    numericId: 8004,
    category: 'provider',
    severity: 'error',
    attribution: 'provider',
    httpStatus: 472,
    retryable: false,
    countAsFailure: true,
    description: 'Ollama returned a biz error.',
  },
  [AgentRuntimeErrorType.ComfyUIBizError]: {
    code: AgentRuntimeErrorType.ComfyUIBizError,
    numericId: 8005,
    category: 'provider',
    severity: 'error',
    attribution: 'provider',
    httpStatus: 472,
    retryable: false,
    countAsFailure: true,
    description: 'ComfyUI returned a biz error.',
  },
  [AgentRuntimeErrorType.ComfyUIEmptyResult]: {
    code: AgentRuntimeErrorType.ComfyUIEmptyResult,
    numericId: 8006,
    category: 'provider',
    severity: 'warning',
    attribution: 'provider',
    httpStatus: 472,
    retryable: false,
    countAsFailure: true,
    description: 'ComfyUI workflow ran but produced no output.',
  },
  [AgentRuntimeErrorType.ComfyUIUploadFailed]: {
    code: AgentRuntimeErrorType.ComfyUIUploadFailed,
    numericId: 8007,
    category: 'provider',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 472,
    retryable: false,
    countAsFailure: false,
    description: 'ComfyUI input upload failed.',
  },
  [AgentRuntimeErrorType.ComfyUIWorkflowError]: {
    code: AgentRuntimeErrorType.ComfyUIWorkflowError,
    numericId: 8008,
    category: 'provider',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 472,
    retryable: false,
    countAsFailure: false,
    description: 'ComfyUI workflow definition is invalid.',
  },
  [AgentRuntimeErrorType.ComfyUIModelError]: {
    code: AgentRuntimeErrorType.ComfyUIModelError,
    numericId: 8009,
    category: 'provider',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 472,
    retryable: false,
    countAsFailure: false,
    description: 'ComfyUI model load / inference failed.',
  },
  [AgentRuntimeErrorType.ProviderContentPolicyViolation]: {
    code: AgentRuntimeErrorType.ProviderContentPolicyViolation,
    numericId: 8010,
    category: 'provider',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 471,
    retryable: false,
    routeFallback: false,
    countAsFailure: false,
    description: 'Provider blocked the request or generated output due to content policy.',
  },
  [AgentRuntimeErrorType.UpstreamGatewayError]: {
    code: AgentRuntimeErrorType.UpstreamGatewayError,
    numericId: 8011,
    category: 'provider',
    severity: 'error',
    attribution: 'provider',
    httpStatus: 471,
    // Gateway hiccups (502/525/HTML bodies) are usually transient.
    retryable: true,
    countAsFailure: true,
    description:
      'Upstream proxy / gateway layer failed (openresty, litellm, HTML 5xx, Cloudflare 525).',
  },
  [AgentRuntimeErrorType.UpstreamMalformedResponse]: {
    code: AgentRuntimeErrorType.UpstreamMalformedResponse,
    numericId: 8012,
    category: 'provider',
    severity: 'error',
    attribution: 'provider',
    httpStatus: 471,
    // Deterministic payload corruption — retrying the same request reproduces it.
    retryable: false,
    countAsFailure: true,
    description:
      'Provider returned a malformed / unparseable payload (marshal failure, bad tool-call JSON, upstream TypeError).',
  },
  [AgentRuntimeErrorType.UpstreamHttpError]: {
    code: AgentRuntimeErrorType.UpstreamHttpError,
    numericId: 8013,
    category: 'provider',
    severity: 'error',
    attribution: 'provider',
    httpStatus: 471,
    retryable: false,
    countAsFailure: true,
    isFallback: true,
    description: 'Bare upstream HTTP error with no further context (e.g. "400 status code").',
  },
  [AgentRuntimeErrorType.ModelEmptyCompletion]: {
    code: AgentRuntimeErrorType.ModelEmptyCompletion,
    numericId: 8014,
    category: 'provider',
    severity: 'warning',
    // The provider returned a successful (HTTP 200) but empty response — its
    // own behavior, not our bug and not a timeout. Mirrors the image analog
    // `ProviderNoImageGenerated` (provider attribution, status 471).
    attribution: 'provider',
    httpStatus: 471,
    // A retry is a new, potentially billable provider request. Surface the
    // empty response immediately and let the user decide whether to retry.
    retryable: false,
    countAsFailure: true,
    description:
      'Provider returned a completion with no user-visible content, tool calls, images, or grounding.',
  },
  [AgentRuntimeErrorType.ModelRefusal]: {
    code: AgentRuntimeErrorType.ModelRefusal,
    numericId: 8015,
    category: 'provider',
    severity: 'warning',
    attribution: 'provider',
    httpStatus: 471,
    retryable: false,
    countAsFailure: false,
    description: 'Provider explicitly refused to produce an otherwise empty completion.',
  },
  [AgentRuntimeErrorType.ModelOutputLimitReached]: {
    code: AgentRuntimeErrorType.ModelOutputLimitReached,
    numericId: 8016,
    category: 'provider',
    severity: 'warning',
    // The default limit is ours (`stepOutputCap`), so the fix is too.
    attribution: 'harness',
    httpStatus: 471,
    // The same request thinks just as long on a retry or another channel, and
    // the used-up output is billed every time.
    retryable: false,
    routeFallback: false,
    countAsFailure: true,
    description:
      'The output-token limit ended the turn before any answer, typically because thinking used it up.',
  },

  // ─── 9xxx Config ──────────────────────────────────────────────────────
  [AgentRuntimeErrorType.InvalidOllamaArgs]: {
    code: AgentRuntimeErrorType.InvalidOllamaArgs,
    numericId: 9001,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'Ollama runtime arguments are invalid.',
  },
  [AgentRuntimeErrorType.InvalidComfyUIArgs]: {
    code: AgentRuntimeErrorType.InvalidComfyUIArgs,
    numericId: 9002,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'ComfyUI runtime arguments are invalid.',
  },
  [AgentRuntimeErrorType.UserConfigError]: {
    code: AgentRuntimeErrorType.UserConfigError,
    numericId: 9003,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description:
      'User-side misconfiguration (bad base URL, missing env var, virtual-key allowlist).',
  },
  [AgentRuntimeErrorType.NoAvailableProvider]: {
    code: AgentRuntimeErrorType.NoAvailableProvider,
    numericId: 9004,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'No provider is configured / enabled for the requested model.',
  },
  [AgentRuntimeErrorType.ConnectionCheckFailed]: {
    code: AgentRuntimeErrorType.ConnectionCheckFailed,
    numericId: 9005,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'Provider connection check failed during setup.',
  },
  [AgentRuntimeErrorType.ProviderBaseURLBlocked]: {
    code: AgentRuntimeErrorType.ProviderBaseURLBlocked,
    numericId: 9006,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description:
      'User-supplied provider base URL resolves to a private / reserved address the server may not reach (SSRF protection).',
  },
  [AgentRuntimeErrorType.ClientLlmExecutorUnavailable]: {
    code: AgentRuntimeErrorType.ClientLlmExecutorUnavailable,
    numericId: 9007,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 409,
    retryable: false,
    countAsFailure: false,
    description:
      'The model is only reachable from the user device and no open LobeHub client picked up the request.',
  },
};

/**
 * Aliases from deprecated string codes to their canonical replacements. Lets
 * `getErrorCodeSpec('QuotaLimitReached')` still resolve to the spec for
 * `RateLimitExceeded` so older callers and stored error records keep working.
 */
const CODE_ALIASES: Record<string, ILobeAgentRuntimeErrorType> = {
  [AgentRuntimeErrorType.QuotaLimitReached]: AgentRuntimeErrorType.RateLimitExceeded,
  // The context-engine throws `PipelineError` (its `error.name`), which lands
  // in stored error records as `errorType: 'PipelineError'`. Resolve it to the
  // disambiguated runtime code.
  PipelineError: AgentRuntimeErrorType.ContextEnginePipelineError,
};

/** Look up the spec for an error code; falls back to `undefined` when unknown. */
export const getErrorCodeSpec = (
  code: SpecErrorCode | string | undefined,
): ErrorCodeSpec | undefined => {
  if (!code) return undefined;
  const canonical = CODE_ALIASES[code] ?? code;
  return ERROR_CODE_SPECS[canonical as SpecErrorCode];
};

/**
 * Format an error code as its stable numeric reference: `E1001`, or `C2002`
 * for a Cloud-only code.
 * Returns `undefined` for codes that are not in the spec table.
 *
 * Use this when surfacing the error in places that need a stable, language-
 * independent identifier — support tickets, public docs anchors, external SDK
 * error mapping, etc.
 */
export const formatErrorRef = (code: SpecErrorCode | string | undefined): string | undefined => {
  const spec = getErrorCodeSpec(code);
  if (!spec) return undefined;
  return `${spec.cloudOnly ? 'C' : 'E'}${spec.numericId}`;
};

const ERROR_REF_PATTERN = /^([CE])(\d{4})$/;

/** References Cloud-only codes had before the `C` series, still in old messages and tickets. */
const FORMER_CLOUD_REFS: Record<string, CloudErrorCode> = {
  E1901: ChatErrorType.WorkspaceModelRestricted,
  E2901: ChatErrorType.FreePlanLimit,
  E2902: ChatErrorType.InsufficientBudgetForModel,
  E2903: ChatErrorType.SubscriptionPlanLimit,
  E4901: ChatErrorType.LobeHubModelDeprecated,
};

/**
 * Inverse of `formatErrorRef`: parse `E1001` back into the matching error
 * code. The former reference of a Cloud-only code still resolves. Returns
 * `undefined` if the ref doesn't correspond to a known spec.
 */
export const parseErrorRef = (ref: string | undefined): SpecErrorCode | undefined => {
  if (!ref) return undefined;
  const match = ERROR_REF_PATTERN.exec(ref);
  if (!match) return undefined;
  const id = Number.parseInt(match[2], 10);
  const cloudOnly = match[1] === 'C';
  for (const spec of Object.values(ERROR_CODE_SPECS)) {
    if (spec?.numericId === id && !!spec.cloudOnly === cloudOnly) return spec.code;
  }
  return FORMER_CLOUD_REFS[ref];
};
